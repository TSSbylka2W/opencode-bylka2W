import { CliRenderEvents, type CliRenderer } from "@opentui/core"

export const IDLE_CLEANUP_DELAY_MS = 2_500

const temporaryCaches = new Set<() => void>()

export function registerTempCache(clear: () => void) {
  temporaryCaches.add(clear)
  return () => {
    temporaryCaches.delete(clear)
  }
}

export function clearTempCaches() {
  for (const clear of temporaryCaches) {
    try {
      clear()
    } catch (error) {
      console.error("Failed to clear temporary render cache", error)
    }
  }
}

export function collectIdleMemory() {
  if (typeof Bun !== "undefined" && typeof Bun.gc === "function") Bun.gc(false)
}

export type IdleMaintenanceOptions = {
  renderer: CliRenderer
  busy?: () => boolean
  clearCaches?: () => void
  collect?: () => void
  delay?: number
}

export function createIdleMaintenance(options: IdleMaintenanceOptions) {
  const { renderer } = options
  const clock = renderer.clock
  const delay = options.delay ?? IDLE_CLEANUP_DELAY_MS
  const busy = options.busy ?? (() => false)
  const clearCaches = options.clearCaches ?? clearTempCaches
  const collect = options.collect ?? collectIdleMemory
  let timer: ReturnType<typeof clock.setTimeout> | undefined
  let lastActivity = 0
  let disposed = false

  function cancel() {
    if (timer === undefined) return
    clock.clearTimeout(timer)
    timer = undefined
  }

  function rendererAtRest() {
    if (renderer.isDestroyed || renderer.liveRequestCount > 0) return false
    const state = renderer.getSchedulerState()
    return !state.isRunning && !state.isRendering && !state.hasScheduledRender
  }

  function schedule(wait: number) {
    if (disposed || renderer.isDestroyed || timer !== undefined) return
    timer = clock.setTimeout(fire, wait)
    const handle = timer as { unref?: () => void }
    handle.unref?.()
  }

  function fire() {
    timer = undefined
    if (disposed || renderer.isDestroyed || busy()) return
    const remaining = delay - (clock.now() - lastActivity)
    if (remaining > 0) {
      schedule(remaining)
      return
    }
    if (!rendererAtRest()) {
      schedule(delay)
      return
    }
    try {
      clearCaches()
    } catch (error) {
      console.error("Failed to clear temporary render caches", error)
    }
    try {
      collect()
    } catch {}
  }

  function wake() {
    if (disposed || renderer.isDestroyed) {
      cancel()
      return
    }
    lastActivity = clock.now()
    if (busy()) {
      cancel()
      return
    }
    schedule(delay)
  }

  renderer.on(CliRenderEvents.FRAME, wake)
  renderer.keyInput.on("keypress", wake)
  renderer.keyInput.on("paste", wake)

  function dispose() {
    if (disposed) return
    disposed = true
    cancel()
    renderer.off(CliRenderEvents.FRAME, wake)
    renderer.keyInput.off("keypress", wake)
    renderer.keyInput.off("paste", wake)
  }

  wake()

  return { wake, cancel, dispose }
}
