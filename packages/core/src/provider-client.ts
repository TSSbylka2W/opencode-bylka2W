import { createHash } from "node:crypto"
import { AI } from "@opencode/ai/effect"
import { Provider } from "./provider.js"

export interface ProviderClientKey {
  readonly providerID?: Provider.ID | string | undefined
  readonly baseURL?: string | undefined
  readonly apiKey?: unknown
  readonly headers?: unknown
}

export interface ClientContext {
  readonly providerID?: Provider.ID | string | undefined
  readonly baseURL?: string | undefined
  readonly apiKey?: unknown
  readonly headers?: unknown
}

interface ClientEntry {
  readonly fetch: typeof globalThis.fetch
  readonly wrapped: typeof globalThis.fetch
  readonly providerID?: string | undefined
  readonly baseURL?: string | undefined
  readonly origin?: string | undefined
}

const MAX_CLIENTS = 64
const clients = new Map<string, ClientEntry>()

const serialize = (value: unknown): string => {
  if (value === undefined) return "undefined"
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? String(value)
  if (Array.isArray(value)) return `[${value.map(serialize).join(",")}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${serialize(item)}`).join(",")}}`
}

const digest = (value: unknown) => createHash("sha256").update(serialize(value)).digest("hex")

export const providerFetchKey = (input: ProviderClientKey) =>
  [
    digest(input.providerID ?? ""),
    digest(input.baseURL ?? ""),
    digest(input.apiKey ?? ""),
    digest(input.headers ?? {}),
  ].join(":")

const keyOf = (settings: Provider.Settings, context?: ClientContext) =>
  providerFetchKey({
    providerID: context?.providerID ?? settings.providerID,
    baseURL: context?.baseURL ?? settings.baseURL,
    apiKey: context?.apiKey ?? settings.apiKey,
    headers: context?.headers ?? settings.headers,
  })

const stringValue = (value: unknown) => (typeof value === "string" ? value : undefined)

const originOf = (value: unknown) => {
  const baseURL = stringValue(value)
  if (baseURL === undefined) return undefined
  try {
    return new URL(baseURL).origin
  } catch {
    return undefined
  }
}

const abortedByCaller = (init?: RequestInit) => {
  const signal = init?.signal
  if (signal?.aborted !== true) return false
  return signal.reason instanceof DOMException && signal.reason.name === "AbortError"
}

const wrap = (key: string, custom: typeof globalThis.fetch): typeof globalThis.fetch => {
  const wrapped = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: BunFetchRequestInit) => {
      try {
        return await custom(input, { ...init, timeout: false })
      } catch (error) {
        if (!abortedByCaller(init)) {
          if (clients.get(key)?.wrapped === wrapped) clients.delete(key)
          AI.preconnect(custom, input, true)
        }
        throw error
      }
    },
    { preconnect: custom.preconnect },
  )
  return wrapped
}

export const cachedRequestFetch = (
  settings: Provider.Settings,
  context?: ClientContext,
): typeof globalThis.fetch | undefined => {
  const custom = settings.fetch
  if (typeof custom !== "function") return undefined
  if (Provider.tls(settings) !== undefined) return undefined
  const key = keyOf(settings, context)
  const existing = clients.get(key)
  if (existing && existing.fetch === custom) return existing.wrapped
  const wrapped = wrap(key, custom)
  const providerID = stringValue(context?.providerID ?? settings.providerID)
  const baseURL = stringValue(context?.baseURL ?? settings.baseURL)
  if (baseURL !== undefined) AI.preconnect(wrapped, baseURL, true)
  clients.delete(key)
  clients.set(key, { fetch: custom, wrapped, providerID, baseURL, origin: originOf(baseURL) })
  while (clients.size > MAX_CLIENTS) {
    const oldest = clients.keys().next().value
    if (oldest === undefined) break
    clients.delete(oldest)
  }
  return wrapped
}

export interface ProviderClientInvalidation {
  readonly providerID?: string | undefined
  readonly url?: string | undefined
}

export const invalidateProviderClients = (input: ProviderClientInvalidation = {}) => {
  if (input.providerID === undefined && input.url === undefined) return
  const origin = originOf(input.url)
  for (const [key, entry] of [...clients]) {
    const matchesProvider = input.providerID !== undefined && entry.providerID === input.providerID
    const matchesOrigin = origin !== undefined && entry.origin === origin
    if (!matchesProvider && !matchesOrigin) continue
    clients.delete(key)
    const target = input.url ?? entry.baseURL
    if (target !== undefined) AI.preconnect(entry.fetch, target, true)
  }
}

export const recoverProviderConnection = (input: ProviderClientInvalidation = {}) => {
  invalidateProviderClients(input)
  if (input.url !== undefined) AI.preconnect(globalThis.fetch, input.url, true)
}
