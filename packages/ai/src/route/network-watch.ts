import { networkInterfaces as readNetworkInterfaces } from "node:os"

export const NETWORK_WATCH_POLL_MS = 100
export const NETWORK_WATCH_SILENCE_MS = 5_000
export const NETWORK_WATCH_PROBE_MS = 1_000
export const NETWORK_WATCH_PROBE_TIMEOUT_MS = 1_500

export type NetworkChangedReason = "interface-changed" | "recovery-probe"

export class NetworkChangedError extends Error {
  constructor(readonly reason: NetworkChangedReason) {
    super(reason === "interface-changed" ? "Network interface changed" : "Network connection recovered")
    this.name = "NetworkChangedError"
  }
}

export interface NetworkWatchOptions {
  readonly url: string | URL | undefined
  readonly onChanged: (error: NetworkChangedError) => void
  readonly interfaces?: () => ReturnType<typeof readNetworkInterfaces>
  readonly fetch?: typeof globalThis.fetch
  readonly pollMs?: number
  readonly silenceMs?: number
  readonly probeMs?: number
  readonly probeTimeoutMs?: number
  readonly simulate?: boolean
}

export interface NetworkWatchHandle {
  readonly touch: () => void
  readonly stop: () => void
}

const noop = (): NetworkWatchHandle => ({ touch: () => {}, stop: () => {} })

const simulateEnabled = (override?: boolean) => {
  if (override !== undefined) return override
  const value = process.env.OPENCODE_SIMULATE?.trim().toLowerCase()
  return value === "1" || value === "true"
}

const isLoopback = (hostname: string) => {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
}

const parseUrl = (value: string | URL | undefined) => {
  if (value === undefined) return undefined
  if (value instanceof URL) return value
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

const snapshot = (interfaces: ReturnType<typeof readNetworkInterfaces>) =>
  Object.entries(interfaces)
    .flatMap(([name, addresses]) =>
      (addresses ?? [])
        .filter((item) => item.internal !== true && typeof item.address === "string")
        .map((item) => `${name}|${item.family}|${item.address}`),
    )
    .sort()
    .join("\n")

export const startNetworkWatch = (options: NetworkWatchOptions): NetworkWatchHandle => {
  if (simulateEnabled(options.simulate)) return noop()
  const url = parseUrl(options.url)
  const interfaces = options.interfaces ?? readNetworkInterfaces
  const probeFetch = options.fetch ?? globalThis.fetch
  const pollMs = options.pollMs ?? NETWORK_WATCH_POLL_MS
  const silenceMs = options.silenceMs ?? NETWORK_WATCH_SILENCE_MS
  const probeMs = options.probeMs ?? NETWORK_WATCH_PROBE_MS
  const probeTimeoutMs = options.probeTimeoutMs ?? NETWORK_WATCH_PROBE_TIMEOUT_MS
  const probeEnabled = url !== undefined && !isLoopback(url.hostname)
  let stopped = false
  let pollTimer: ReturnType<typeof setInterval> | undefined
  let silenceTimer: ReturnType<typeof setTimeout> | undefined
  let probeTimer: ReturnType<typeof setInterval> | undefined
  let generation = 0
  let initial: string | undefined

  const clearTimers = () => {
    if (pollTimer !== undefined) clearInterval(pollTimer)
    if (silenceTimer !== undefined) clearTimeout(silenceTimer)
    if (probeTimer !== undefined) clearInterval(probeTimer)
    pollTimer = undefined
    silenceTimer = undefined
    probeTimer = undefined
    generation++
  }

  const notify = (reason: NetworkChangedReason) => {
    if (stopped) return
    stopped = true
    clearTimers()
    options.onChanged(new NetworkChangedError(reason))
  }

  const probe = (current: number) => {
    if (stopped || current !== generation || url === undefined) return
    let request: Promise<Response>
    try {
      request = probeFetch(url.origin, { method: "HEAD", signal: AbortSignal.timeout(probeTimeoutMs) })
    } catch {
      return
    }
    Promise.resolve(request).then(
      (response) => {
        if (stopped || current !== generation || response === undefined) return
        notify("recovery-probe")
      },
      () => {},
    )
  }

  const resetSilence = () => {
    if (stopped || !probeEnabled) return
    if (silenceTimer !== undefined) clearTimeout(silenceTimer)
    if (probeTimer !== undefined) clearInterval(probeTimer)
    silenceTimer = undefined
    probeTimer = undefined
    const current = ++generation
    silenceTimer = setTimeout(() => {
      silenceTimer = undefined
      if (stopped || current !== generation) return
      probe(current)
      probeTimer = setInterval(() => probe(current), probeMs)
    }, silenceMs)
  }

  if (pollMs > 0) {
    try {
      initial = snapshot(interfaces())
    } catch {
      initial = undefined
    }
    pollTimer = setInterval(() => {
      if (stopped) return
      let current: string
      try {
        current = snapshot(interfaces())
      } catch {
        return
      }
      if (initial === undefined) {
        initial = current
        return
      }
      if (current !== initial) notify("interface-changed")
    }, pollMs)
  }

  resetSilence()

  return {
    touch: () => {
      if (stopped) return
      resetSilence()
    },
    stop: () => {
      if (stopped) return
      stopped = true
      clearTimers()
    },
  }
}
