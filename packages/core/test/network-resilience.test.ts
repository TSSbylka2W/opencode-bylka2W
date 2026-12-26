import { describe, expect } from "bun:test"
import { AIError } from "@opencode/ai/effect"
import { ModelRetry } from "@opencode/core/model-retry"
import { cachedRequestFetch, invalidateProviderClients, providerFetchKey, recoverProviderConnection } from "@opencode/core/provider-client"
import { Effect } from "effect"
import { it } from "./lib/effect"

const networkChanged = (url = "https://api.example.test/v1/chat") =>
  new AIError({
    reason: new AIError.Network({
      message: "Network interface changed",
      transport: "http",
      operation: "request",
      code: "NETWORK_CHANGED",
      url,
    }),
  })

const network = (url = "https://api.example.test/v1/chat") =>
  new AIError({
    reason: new AIError.Network({
      message: "Connection lost",
      transport: "http",
      operation: "read",
      code: "ECONNRESET",
      url,
    }),
  })

const timeout = (url = "https://api.example.test/v1/chat") =>
  new AIError({
    reason: new AIError.Timeout({
      message: "Stream idle timeout",
      operation: "read",
      url,
    }),
  })

const preconnectFetch = (events: Array<string>) => {
  const fetch = Object.assign(
    async (_input: Parameters<typeof globalThis.fetch>[0], _init?: RequestInit) => new Response("ok"),
    {
      preconnect: (url: string | URL) => {
        events.push(String(url))
      },
    },
  )
  return fetch
}

const withEnv = <A, E, R>(key: string, value: string | undefined, effect: () => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.env[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
      return previous
    }),
    effect,
    (previous) =>
      Effect.sync(() => {
        if (previous === undefined) delete process.env[key]
        else process.env[key] = previous
      }),
  )

describe("provider client cache", () => {
  it.effect("reuses a wrapped fetch per provider, base URL, API key and headers", () =>
    withEnv("OPENCODE_SIMULATE", undefined, () =>
      Effect.gen(function* () {
        const events: Array<string> = []
        const custom = preconnectFetch(events)
        const base = {
          fetch: custom,
          providerID: "acme",
          baseURL: "https://api.example.test/v1",
          apiKey: "key-1",
          headers: { "x-a": "1" },
        }
        const first = cachedRequestFetch(base, base)
        const second = cachedRequestFetch({ ...base, headers: { "x-a": "1" } }, base)
        expect(first).toBeDefined()
        expect(second).toBe(first)
        expect(cachedRequestFetch({ ...base, providerID: "other" }, { ...base, providerID: "other" })).not.toBe(first)
        expect(cachedRequestFetch({ ...base, baseURL: "https://api.other.test/v1" }, { ...base, baseURL: "https://api.other.test/v1" })).not.toBe(first)
        expect(cachedRequestFetch({ ...base, apiKey: "key-2" }, { ...base, apiKey: "key-2" })).not.toBe(first)
        expect(cachedRequestFetch({ ...base, headers: { "x-a": "2" } }, { ...base, headers: { "x-a": "2" } })).not.toBe(first)
        expect(providerFetchKey(base)).not.toBe(providerFetchKey({ ...base, headers: { "x-a": "2" } }))
        expect(first?.preconnect).toBe(custom.preconnect)
        expect(events).toContain("https://api.example.test")
      }),
    ),
  )

  it.effect("skips loopback and simulated preconnect while preserving custom preconnect", () =>
    withEnv("OPENCODE_SIMULATE", undefined, () =>
      Effect.gen(function* () {
        const events: Array<string> = []
        const custom = preconnectFetch(events)
        const loopback = cachedRequestFetch(
          { fetch: custom, baseURL: "http://127.0.0.1:8080/v1" },
          { providerID: "local", baseURL: "http://127.0.0.1:8080/v1" },
        )
        expect(loopback?.preconnect).toBe(custom.preconnect)
        expect(events).toEqual([])
        const called: Array<string> = []
        const preconnect = (url: string) => {
          called.push(url)
        }
        const fetch = Object.assign(async () => new Response("ok"), { preconnect })
        yield* withEnv("OPENCODE_SIMULATE", "true", () =>
          Effect.sync(() => {
            const wrapped = cachedRequestFetch(
              { fetch, baseURL: "https://api.example.test/v1" },
              { providerID: "sim", baseURL: "https://api.example.test/v1" },
            )
            expect(wrapped).toBeDefined()
            expect(called).toEqual([])
          }),
        )
        const wrapped = cachedRequestFetch(
          { fetch, baseURL: "https://api.example.test/v1" },
          { providerID: "sim", baseURL: "https://api.example.test/v1" },
        )
        wrapped?.preconnect?.("https://api.example.test")
        expect(called).toContain("https://api.example.test")
      }),
    ),
  )

  it.effect("invalidates failed clients and forces a fresh preconnect before retry", () =>
    withEnv("OPENCODE_SIMULATE", undefined, () =>
      Effect.gen(function* () {
        const events: Array<string> = []
        let reject = false
        const custom = Object.assign(
          async (_input: Parameters<typeof fetch>[0], _init?: RequestInit) => {
            if (reject) throw new Error("socket closed")
            return new Response("ok")
          },
          {
            preconnect: (url: string) => {
              events.push(url)
            },
          },
        )
        const settings = {
          fetch: custom,
          providerID: "acme",
          baseURL: "https://api.example.test/v1",
          apiKey: "key-1",
          headers: { "x-a": "1" },
        }
        const context = { providerID: "acme", baseURL: settings.baseURL, apiKey: settings.apiKey, headers: settings.headers }
        const first = cachedRequestFetch(settings, context)
        expect(events).toContain("https://api.example.test")
        events.length = 0
        reject = true
        yield* Effect.promise(() => first!("https://api.example.test/v1/chat").catch(() => undefined))
        expect(events).toContain("https://api.example.test")
        reject = false
        const afterFailure = cachedRequestFetch(settings, context)
        expect(afterFailure).not.toBe(first)
        expect(cachedRequestFetch(settings, context)).toBe(afterFailure)
        events.length = 0
        invalidateProviderClients({ providerID: "acme" })
        expect(events).toContain("https://api.example.test")
        const recovered = cachedRequestFetch(settings, context)
        expect(recovered).not.toBe(afterFailure)
        events.length = 0
        recoverProviderConnection({ url: "https://api.example.test/v1/chat" })
        expect(events).toContain("https://api.example.test")
        expect(cachedRequestFetch(settings, context)).not.toBe(recovered)
      }),
    ),
  )

  it.effect("keeps an existing client when a caller aborts it", () =>
    withEnv("OPENCODE_SIMULATE", undefined, () =>
      Effect.gen(function* () {
        const events: Array<string> = []
        const custom = false
          ? fetch
          : Object.assign(
              async (_input: Parameters<typeof fetch>[0], init?: RequestInit) => {
                if (init?.signal?.aborted) throw init.signal.reason
                return new Promise<Response>((_resolve, reject) => {
                  init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true })
                })
              },
              { preconnect: (url: string) => events.push(url) },
            )
        const settings = { fetch: custom, providerID: "abort", baseURL: "https://api.example.test/v1" }
        const context = { providerID: "abort", baseURL: settings.baseURL }
        const first = cachedRequestFetch(settings, context)
        expect(first).toBeDefined()
        events.length = 0
        const controller = new AbortController()
        const pending = first!("https://api.example.test/v1/chat", { signal: controller.signal }).catch(() => undefined)
        controller.abort()
        yield* Effect.promise(() => pending)
        expect(events).toEqual([])
        expect(cachedRequestFetch(settings, context)).toBe(first)
      }),
    ),
  )
})

describe("network retry policy", () => {
  it.effect("retries network changes after 250ms and ordinary network failures exponentially from 400ms", () =>
    Effect.gen(function* () {
      const changed = yield* ModelRetry.policy
      const delays: Array<number> = []
      for (let i = 0; i < 3; i++) {
        const decision = yield* changed({ cause: networkChanged(), retry: true })
        expect(decision?.retry).toBeTrue()
        delays.push(decision?.delay ?? -1)
      }
      expect(delays).toEqual([250, 250, 250])
      const ordinary = yield* ModelRetry.policy
      const ordinaryDelays: Array<number> = []
      for (let i = 0; i < 3; i++) {
        const decision = yield* ordinary({ cause: network(), retry: true })
        ordinaryDelays.push(decision?.delay ?? -1)
      }
      expect(ordinaryDelays).toEqual([400, 800, 1_600])
      const timeouts = yield* ModelRetry.policy
      const timeoutDecision = yield* timeouts({ cause: timeout(), retry: true })
      expect(timeoutDecision?.retry).toBeTrue()
      expect(timeoutDecision?.delay).toBe(400)
      const limit = yield* ModelRetry.policy
      const limitDecision = yield* limit({
        cause: new AIError({ reason: new AIError.RateLimit({ message: "slow", retryAfterMs: 7_000 }) }),
        retry: true,
      })
      expect(limitDecision?.delay).toBeGreaterThanOrEqual(7_000)
    }),
  )

  it.effect("does not invalidate a client for certificate failures or non-retried attempts", () =>
    withEnv("OPENCODE_SIMULATE", undefined, () =>
      Effect.gen(function* () {
        const events: Array<string> = []
        const custom = preconnectFetch(events)
        const settings = {
          fetch: custom,
          providerID: "cert",
          baseURL: "https://api.example.test/v1",
          apiKey: "key",
          headers: {},
        }
        const context = { providerID: "cert", baseURL: settings.baseURL, apiKey: settings.apiKey, headers: settings.headers }
        const before = cachedRequestFetch(settings, context)
        events.length = 0
        const policy = yield* ModelRetry.policy
        const certificate = new AIError({
          reason: new AIError.Network({
            message: "DEPTH_ZERO_SELF_SIGNED_CERT",
            transport: "http",
            operation: "request",
            code: "DEPTH_ZERO_SELF_SIGNED_CERT",
            url: "https://api.example.test/v1/chat",
          }),
        })
        const certificateDecision = yield* policy({ cause: certificate, retry: true })
        expect(certificateDecision).toBeUndefined()
        expect(events).toEqual([])
        expect(cachedRequestFetch(settings, context)).toBe(before)
        const nonRetry = yield* ModelRetry.policy
        const nonRetryDecision = yield* nonRetry({ cause: network(), retry: false })
        expect(nonRetryDecision?.retry).toBeFalse()
        expect(events).toEqual([])
        expect(cachedRequestFetch(settings, context)).toBe(before)
        const retry = yield* ModelRetry.policy
        yield* Effect.sync(() => retry({ cause: network(), retry: true }))
        const decision = yield* retry({ cause: network(), retry: true })
        expect(decision?.retry).toBeTrue()
        expect(events.length).toBeGreaterThanOrEqual(1)
        expect(cachedRequestFetch(settings, context)).not.toBe(before)
      }),
    ),
  )

  it.effect("uses the provider origin to recover the matching cached client", () =>
    withEnv("OPENCODE_SIMULATE", undefined, () =>
      Effect.gen(function* () {
        const acmeEvents: Array<string> = []
        const otherEvents: Array<string> = []
        const acme = preconnectFetch(acmeEvents)
        const other = preconnectFetch(otherEvents)
        const acmeSettings = { fetch: acme, providerID: "acme", baseURL: "https://api.example.test/v1" }
        const otherSettings = { fetch: other, providerID: "other", baseURL: "https://other.example.test/v1" }
        const acmeContext = { providerID: "acme", baseURL: acmeSettings.baseURL }
        const otherContext = { providerID: "other", baseURL: otherSettings.baseURL }
        const acmeBefore = cachedRequestFetch(acmeSettings, acmeContext)
        const otherBefore = cachedRequestFetch(otherSettings, otherContext)
        acmeEvents.length = 0
        otherEvents.length = 0
        const policy = yield* ModelRetry.policy
        const decision = yield* policy({
          cause: network("https://api.example.test/v1/chat"),
          retry: true,
        })
        expect(decision?.retry).toBeTrue()
        expect(acmeEvents).toContain("https://api.example.test")
        expect(otherEvents).toEqual([])
        expect(cachedRequestFetch(acmeSettings, acmeContext)).not.toBe(acmeBefore)
        expect(cachedRequestFetch(otherSettings, otherContext)).toBe(otherBefore)
      }),
    ),
  )
})
