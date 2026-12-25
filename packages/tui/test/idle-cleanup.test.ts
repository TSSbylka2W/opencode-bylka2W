import { expect, spyOn, test } from "bun:test"
import { EventEmitter } from "node:events"
import { CliRenderEvents, SyntaxStyle, type CliRenderer } from "@opentui/core"
import { ManualClock, createTestRenderer } from "@opentui/core/testing"
import {
  IDLE_CLEANUP_DELAY_MS,
  clearTempCaches,
  collectIdleMemory,
  createIdleMaintenance,
  registerTempCache,
} from "../src/util/idle-cleanup"
import { createAppFixture } from "./fixture/app"

function createFakeRenderer(clock = new ManualClock()) {
  const events = new EventEmitter()
  const input = new EventEmitter()
  const scheduler = { isRunning: false, isRendering: false, hasScheduledRender: false }
  const renderer = {
    clock,
    keyInput: input,
    isDestroyed: false,
    liveRequestCount: 0,
    getSchedulerState: () => ({ ...scheduler }),
    on: (event: string, listener: () => void) => {
      events.on(event, listener)
    },
    off: (event: string, listener: () => void) => {
      events.off(event, listener)
    },
  }
  return {
    renderer: renderer as unknown as CliRenderer,
    scheduler,
    emitFrame: () => events.emit(CliRenderEvents.FRAME),
    input,
    frameListeners: () => events.listenerCount(CliRenderEvents.FRAME),
    setLive: (value: number) => {
      renderer.liveRequestCount = value
    },
    setDestroyed: () => {
      renderer.isDestroyed = true
    },
  }
}

test("idle cleanup clears caches then soft-collects once per rest period", () => {
  const clock = new ManualClock()
  const { renderer, emitFrame } = createFakeRenderer(clock)
  const calls: string[] = []
  const idle = createIdleMaintenance({
    renderer,
    clearCaches: () => calls.push("caches"),
    collect: () => calls.push("gc"),
  })
  try {
    expect(clock.pendingTimerCount).toBe(1)
    clock.advance(IDLE_CLEANUP_DELAY_MS - 1)
    expect(calls).toEqual([])
    clock.advance(1)
    expect(calls).toEqual(["caches", "gc"])
    expect(clock.pendingTimerCount).toBe(0)

    clock.advance(IDLE_CLEANUP_DELAY_MS * 3)
    expect(calls).toEqual(["caches", "gc"])

    emitFrame()
    expect(clock.pendingTimerCount).toBe(1)
    clock.advance(IDLE_CLEANUP_DELAY_MS)
    expect(calls).toEqual(["caches", "gc", "caches", "gc"])
  } finally {
    idle.dispose()
  }
})

test("frames, keypresses and pastes restart the quiet countdown", () => {
  const clock = new ManualClock()
  const { renderer, emitFrame, input } = createFakeRenderer(clock)
  const calls: string[] = []
  const idle = createIdleMaintenance({
    renderer,
    delay: 100,
    clearCaches: () => calls.push("caches"),
    collect: () => calls.push("gc"),
  })
  try {
    clock.advance(60)
    emitFrame()
    clock.advance(60)
    expect(calls).toEqual([])
    input.emit("keypress")
    clock.advance(99)
    expect(calls).toEqual([])
    input.emit("paste")
    clock.advance(99)
    expect(calls).toEqual([])
    clock.advance(1)
    expect(calls).toEqual(["caches", "gc"])
  } finally {
    idle.dispose()
  }
})

test("busy sessions cancel the countdown and allow cleanup after settling", () => {
  const clock = new ManualClock()
  const { renderer, emitFrame, input } = createFakeRenderer(clock)
  let busy = true
  const calls: string[] = []
  const idle = createIdleMaintenance({
    renderer,
    delay: 100,
    busy: () => busy,
    clearCaches: () => calls.push("caches"),
    collect: () => calls.push("gc"),
  })
  try {
    expect(clock.pendingTimerCount).toBe(0)
    emitFrame()
    input.emit("keypress")
    expect(clock.pendingTimerCount).toBe(0)
    clock.advance(100)
    expect(calls).toEqual([])

    busy = false
    idle.wake()
    clock.advance(100)
    expect(calls).toEqual(["caches", "gc"])

    idle.wake()
    expect(clock.pendingTimerCount).toBe(1)
    busy = true
    clock.advance(100)
    expect(calls).toEqual(["caches", "gc"])
    expect(clock.pendingTimerCount).toBe(0)
    busy = false
    idle.wake()
    clock.advance(100)
    expect(calls).toEqual(["caches", "gc", "caches", "gc"])
  } finally {
    idle.dispose()
  }
})

test("active animation or scheduled render work defers cleanup until the renderer rests", () => {
  const clock = new ManualClock()
  const { renderer, scheduler, setLive } = createFakeRenderer(clock)
  const calls: string[] = []
  const idle = createIdleMaintenance({
    renderer,
    delay: 100,
    clearCaches: () => calls.push("caches"),
    collect: () => calls.push("gc"),
  })
  try {
    scheduler.isRunning = true
    clock.advance(100)
    expect(calls).toEqual([])
    expect(clock.pendingTimerCount).toBe(1)

    scheduler.isRunning = false
    setLive(1)
    clock.advance(100)
    expect(calls).toEqual([])
    expect(clock.pendingTimerCount).toBe(1)

    setLive(0)
    scheduler.hasScheduledRender = true
    clock.advance(100)
    expect(calls).toEqual([])
    expect(clock.pendingTimerCount).toBe(1)

    scheduler.hasScheduledRender = false
    clock.advance(99)
    expect(calls).toEqual([])
    clock.advance(1)
    expect(calls).toEqual(["caches", "gc"])
  } finally {
    idle.dispose()
  }
})

test("dispose removes listeners and cancels pending cleanup", () => {
  const clock = new ManualClock()
  const { renderer, emitFrame, input, frameListeners } = createFakeRenderer(clock)
  const calls: string[] = []
  const idle = createIdleMaintenance({
    renderer,
    delay: 100,
    clearCaches: () => calls.push("caches"),
    collect: () => calls.push("gc"),
  })
  expect(frameListeners()).toBe(1)
  expect(input.listenerCount("keypress")).toBe(1)
  expect(input.listenerCount("paste")).toBe(1)
  expect(clock.pendingTimerCount).toBe(1)

  idle.dispose()
  idle.dispose()
  expect(clock.pendingTimerCount).toBe(0)
  expect(frameListeners()).toBe(0)
  expect(input.listenerCount("keypress")).toBe(0)
  expect(input.listenerCount("paste")).toBe(0)

  emitFrame()
  input.emit("keypress")
  idle.wake()
  clock.advance(100)
  expect(calls).toEqual([])
  expect(clock.pendingTimerCount).toBe(0)
})

test("destroyed renderers do not schedule cleanup", () => {
  const clock = new ManualClock()
  const { renderer, emitFrame, setDestroyed } = createFakeRenderer(clock)
  const calls: string[] = []
  const idle = createIdleMaintenance({
    renderer,
    delay: 100,
    clearCaches: () => calls.push("caches"),
    collect: () => calls.push("gc"),
  })
  try {
    setDestroyed()
    emitFrame()
    idle.wake()
    clock.advance(100)
    expect(calls).toEqual([])
    expect(clock.pendingTimerCount).toBe(0)
  } finally {
    idle.dispose()
  }
})

test("collectIdleMemory asks Bun for a soft collection", () => {
  const gc = spyOn(Bun, "gc").mockImplementation(() => {})
  try {
    collectIdleMemory()
    expect(gc).toHaveBeenCalledTimes(1)
    expect(gc).toHaveBeenCalledWith(false)
  } finally {
    gc.mockRestore()
  }
})

test("temporary cache registry unregisters and isolates failures", () => {
  const calls: string[] = []
  const errors = spyOn(console, "error").mockImplementation(() => {})
  const first = registerTempCache(() => calls.push("first"))
  const broken = registerTempCache(() => {
    throw new Error("boom")
  })
  const last = registerTempCache(() => calls.push("last"))
  try {
    clearTempCaches()
    expect(calls).toEqual(["first", "last"])
    expect(errors).toHaveBeenCalledTimes(1)
    first()
    broken()
    last()
    clearTempCaches()
    expect(calls).toEqual(["first", "last"])
  } finally {
    first()
    broken()
    last()
    errors.mockRestore()
  }
})

test("registered SyntaxStyle caches are emptied without touching styles", async () => {
  const setup = await createTestRenderer({ width: 20, height: 5 })
  const style = SyntaxStyle.fromStyles({ default: { fg: "#ffffff" } }, setup.renderer.nativeScene)
  const unregister = registerTempCache(() => style.clearCache())
  try {
    style.mergeStyles("default")
    style.mergeStyles("default", "default")
    expect(style.getCacheSize()).toBeGreaterThan(0)
    clearTempCaches()
    expect(style.getCacheSize()).toBe(0)
    expect(style.getStyle("default")).toBeDefined()
  } finally {
    unregister()
    style.destroy()
    setup.renderer.destroy()
  }
})

test("app idle cleanup clears temporary caches, soft-collects once, and keeps input responsive", async () => {
  await using setup = await createAppFixture({ width: 100, height: 30 })
  await setup.ready
  await setup.waitForFrame((frame) => frame.includes("commands"))
  setup.renderer.pause()
  let cleared = 0
  const unregister = registerTempCache(() => {
    cleared++
  })
  const gc = spyOn(Bun, "gc").mockImplementation(() => {})
  try {
    const deadline = Date.now() + 8000
    while (cleared === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    expect(cleared).toBe(1)
    expect(gc.mock.calls).toEqual([[false]])

    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(cleared).toBe(1)
    expect(gc.mock.calls).toEqual([[false]])

    const started = performance.now()
    await setup.mockInput.typeText("idle-key")
    await setup.waitForFrame((frame) => frame.includes("idle-key"))
    expect(performance.now() - started).toBeLessThan(1000)
  } finally {
    unregister()
    gc.mockRestore()
  }
})
