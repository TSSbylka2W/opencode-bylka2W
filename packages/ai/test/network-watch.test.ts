import { describe, expect, test } from "bun:test"
import { networkInterfaces } from "node:os"
import {
  NETWORK_WATCH_POLL_MS,
  NETWORK_WATCH_PROBE_MS,
  NETWORK_WATCH_PROBE_TIMEOUT_MS,
  NETWORK_WATCH_SILENCE_MS,
  NetworkChangedError,
  startNetworkWatch,
} from "../src/route/network-watch.js"

const interfacesWith = (address: string) => () =>
  ({
    eth0: [{ address, netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: `${address}/24` }],
  }) as ReturnType<typeof networkInterfaces>

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("NetworkWatch", () => {
  test("notifies on interface address changes and stops polling afterwards", async () => {
    expect(NETWORK_WATCH_POLL_MS).toBe(100)
    expect(NETWORK_WATCH_SILENCE_MS).toBe(5_000)
    expect(NETWORK_WATCH_PROBE_MS).toBe(1_000)
    expect(NETWORK_WATCH_PROBE_TIMEOUT_MS).toBe(1_500)
    let address = "10.0.0.5"
    let calls = 0
    let probes = 0
    const started = performance.now()
    const changed = new Promise<NetworkChangedError>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("interface change was not detected")), 1_000)
      const watch = startNetworkWatch({
        url: "https://api.example.test/v1/chat",
        pollMs: 15,
        silenceMs: 10_000,
        interfaces: () => {
          calls++
          return interfacesWith(address)()
        },
        fetch: Object.assign(
          async () => {
            probes++
            return new Response(null, { status: 200 })
          },
          { preconnect: () => {} },
        ),
        onChanged: (error) => {
          clearTimeout(timeout)
          watch.stop()
          resolve(error)
        },
      })
    })
    await wait(40)
    address = "10.0.0.6"
    const error = await changed
    const elapsed = performance.now() - started
    const callsAtChange = calls
    expect(error).toBeInstanceOf(NetworkChangedError)
    expect(error.reason).toBe("interface-changed")
    expect(elapsed).toBeLessThan(1_000)
    expect(callsAtChange).toBeGreaterThan(1)
    expect(probes).toBe(0)
    await wait(50)
    expect(calls).toBe(callsAtChange)
  })

  test("recovers with a background HEAD probe after stream silence", async () => {
    const requests: Array<{ url: string; method: string | undefined; signal: AbortSignal | undefined }> = []
    const started = performance.now()
    const result = await new Promise<{ error: NetworkChangedError; elapsed: number }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("recovery probe did not fire")), 1_000)
      const watch = startNetworkWatch({
        url: "https://api.example.test/v1/chat",
        pollMs: 0,
        silenceMs: 40,
        probeMs: 10,
        probeTimeoutMs: 25,
        fetch: Object.assign(
          (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
            requests.push({
              url: String(input),
              method: init?.method,
              signal: init?.signal ?? undefined,
            })
            return Promise.resolve(new Response(null, { status: 204 }))
          },
          { preconnect: () => {} },
        ),
        onChanged: (error) => {
          clearTimeout(timeout)
          watch.stop()
          resolve({ error, elapsed: performance.now() - started })
        },
      })
    })
    expect(result.error).toBeInstanceOf(NetworkChangedError)
    expect(result.error.reason).toBe("recovery-probe")
    expect(result.elapsed).toBeGreaterThanOrEqual(35)
    expect(result.elapsed).toBeLessThan(500)
    expect(requests.length).toBeGreaterThanOrEqual(1)
    expect(requests[0]?.url).toBe("https://api.example.test")
    expect(requests[0]?.method).toBe("HEAD")
    expect(requests[0]?.signal).toBeInstanceOf(AbortSignal)
  })

  test("waits for silence when stream activity touches the watch", async () => {
    let probes = 0
    const started = performance.now()
    const watch = startNetworkWatch({
      url: "https://api.example.test/v1/chat",
      pollMs: 0,
      silenceMs: 45,
      probeMs: 10,
      fetch: Object.assign(
        async () => {
          probes++
          return new Response(null, { status: 200 })
        },
        { preconnect: () => {} },
      ),
      onChanged: () => {
        throw new Error("unexpected notification")
      },
    })
    for (let i = 0; i < 4; i++) {
      await wait(20)
      watch.touch()
    }
    expect(probes).toBe(0)
    expect(performance.now() - started).toBeGreaterThanOrEqual(70)
    watch.stop()
    await wait(60)
    expect(probes).toBe(0)
  })

  test("does not probe loopback addresses or under OPENCODE_SIMULATE", async () => {
    let probes = 0
    const fetch = Object.assign(
      async () => {
        probes++
        return new Response(null, { status: 200 })
      },
      { preconnect: () => {} },
    )
    const loopback = startNetworkWatch({
      url: "http://localhost:8080/v1/chat",
      pollMs: 0,
      silenceMs: 15,
      probeMs: 10,
      fetch,
      onChanged: () => {
        throw new Error("unexpected loopback notification")
      },
    })
    const simulated = startNetworkWatch({
      url: "https://api.example.test/v1/chat",
      pollMs: 10,
      silenceMs: 15,
      probeMs: 10,
      simulate: true,
      fetch,
      onChanged: () => {
        throw new Error("unexpected simulated notification")
      },
    })
    await wait(80)
    loopback.stop()
    simulated.stop()
    expect(probes).toBe(0)
    const previous = process.env.OPENCODE_SIMULATE
    process.env.OPENCODE_SIMULATE = "true"
    try {
      const envSimulated = startNetworkWatch({
        url: "https://api.example.test/v1/chat",
        pollMs: 0,
        silenceMs: 10,
        probeMs: 10,
        fetch,
        onChanged: () => {
          throw new Error("unexpected env simulated notification")
        },
      })
      await wait(50)
      envSimulated.stop()
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_SIMULATE
      else process.env.OPENCODE_SIMULATE = previous
    }
    expect(probes).toBe(0)
  })

  test("stops all timers without notifying", async () => {
    let probes = 0
    const watch = startNetworkWatch({
      url: "https://api.example.test/v1/chat",
      pollMs: 10,
      silenceMs: 15,
      probeMs: 10,
      interfaces: interfacesWith("10.0.0.1"),
      fetch: Object.assign(
        async () => {
          probes++
          return new Response(null, { status: 200 })
        },
        { preconnect: () => {} },
      ),
      onChanged: () => {
        throw new Error("unexpected notification after stop")
      },
    })
    watch.stop()
    watch.stop()
    await wait(80)
    expect(probes).toBe(0)
  })

  test("notifies once when a probe recovers", async () => {
    let notifications = 0
    const watch = startNetworkWatch({
      url: "https://api.example.test/v1/chat",
      pollMs: 0,
      silenceMs: 10,
      probeMs: 5,
      fetch: Object.assign(async () => new Response(null, { status: 200 }), { preconnect: () => {} }),
      onChanged: (error) => {
        notifications++
        expect(error.reason).toBe("recovery-probe")
      },
    })
    await wait(80)
    watch.stop()
    expect(notifications).toBe(1)
  })
})
