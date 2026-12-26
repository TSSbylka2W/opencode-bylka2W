type Fetch = typeof globalThis.fetch
type Input = Request | string | URL

const origins = new WeakMap<object, Set<string>>()

const enabled = () => {
  const value = process.env.OPENCODE_SIMULATE?.trim().toLowerCase()
  return value !== "1" && value !== "true"
}

const loopback = (hostname: string) => {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "")
  return host === "localhost" || host === "127.0.0.1" || host === "::1"
}

const parse = (input: Input) => {
  try {
    const url = input instanceof Request ? new URL(input.url) : input instanceof URL ? input : new URL(input)
    return url.protocol === "http:" || url.protocol === "https:" ? url : undefined
  } catch {
    return undefined
  }
}

export const preconnect = (fetch: Fetch | undefined, input: Input, force = false) => {
  if (!enabled()) return
  const url = parse(input)
  if (!url || loopback(url.hostname)) return
  const fn = fetch?.preconnect
  if (typeof fn !== "function") return
  let seen = origins.get(fn)
  if (!seen) {
    seen = new Set()
    origins.set(fn, seen)
  }
  if (!force && seen.has(url.origin)) return
  seen.add(url.origin)
  try {
    const result = fn.call(fetch, url.origin) as unknown
    if (result && typeof (result as PromiseLike<unknown>).then === "function") {
      Promise.resolve(result).catch(() => {})
    }
  } catch {}
}

export const withAbortSignal = (fetch: Fetch, signal: AbortSignal): Fetch =>
  Object.assign(
    (input: Parameters<Fetch>[0], init?: RequestInit) =>
      fetch(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
      }),
    { preconnect: fetch.preconnect },
  )
