import { describe, expect } from "bun:test"
import { Cause, Deferred, Duration, Effect, Exit, Fiber, Layer, Schedule, Stream } from "effect"
import { HttpClientRequest } from "effect/http"
import * as TestClock from "effect/testing/TestClock"
import { ai, AIError } from "../src/effect.js"
import { OpenAI } from "../src/providers/openai.js"
import { RequestExecutor } from "../src/route/executor.js"
import { NetworkChangedError } from "../src/route/network-watch.js"
import { dynamicResponse, handlerLayer } from "./lib/http.js"
import { deltaChunk, finishChunk } from "./lib/openai-chunks.js"
import { sseEvents } from "./lib/sse.js"
import { it } from "./lib/effect.js"

const request = HttpClientRequest.post("https://provider.test/v1/messages")
const model = OpenAI.openai({ baseURL: "https://provider.test/v1", apiKey: "test" }).model("gpt-4.1-mini", {
  api: "chat-completions",
})

const fakeFetch = (handler: (input: Parameters<typeof fetch>[0], init?: RequestInit) => Promise<Response>) =>
  Object.assign(handler, { preconnect: () => {} })

const executorLayer = Layer.provide(
  RequestExecutor.layer,
  handlerLayer(() => Effect.die(new Error("unexpected default HTTP request"))),
)

const responseBody = (
  executor: RequestExecutor.Interface,
  req: HttpClientRequest.HttpClientRequest,
  middleware?: Parameters<RequestExecutor.Interface["execute"]>[1],
) => Stream.unwrap(Effect.map(executor.execute(req, middleware), RequestExecutor.responseStream))

const stalledSse = (pulled: Deferred.Deferred<void>) => {
  const encoder = new TextEncoder()
  const blocked = new Promise<void>(() => {})
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(deltaChunk({ content: "Hi" }))}\n\n`))
    },
    async pull() {
      Deferred.doneUnsafe(pulled, Effect.void)
      await blocked
    },
  })
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
}

const streamingSse = () => {
  const encoder = new TextEncoder()
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(deltaChunk({ content: "Hi" }))}\n\n`))
        controller.close()
      },
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } },
  )
}

describe("Network resilience", () => {
  it.effect("maps a network change to a retryable NETWORK_CHANGED error", () =>
    Effect.gen(function* () {
      let signalAtAbort: AbortSignal | undefined
      const fetch = fakeFetch((_input, init) => {
        signalAtAbort = init?.signal ?? undefined
        return Promise.reject(new NetworkChangedError("interface-changed"))
      })
      const executor = yield* RequestExecutor.Service
      const error = yield* executor.execute(request, RequestExecutor.withFetch(fetch)).pipe(Effect.flip)
      expect(error).toBeInstanceOf(AIError)
      expect(error.reason).toMatchObject({ _tag: "Network", code: "NETWORK_CHANGED" })
      expect(error.isRetryable).toBeTrue()
      expect(signalAtAbort).toBeInstanceOf(AbortSignal)
    }).pipe(Effect.provide(executorLayer)),
  )

  it.effect("aborts the request stream with the idle timeout reason and marks it retryable", () =>
    Effect.gen(function* () {
      const pulled = yield* Deferred.make<void>()
      let signal: AbortSignal | undefined
      const fetch = fakeFetch((_input, init) => {
        signal = init?.signal ?? undefined
        return Promise.resolve(stalledSse(pulled))
      })
      const executor = yield* RequestExecutor.Service
      const fiber = yield* responseBody(executor, request, RequestExecutor.withFetch(fetch)).pipe(
        Stream.runDrain,
        Effect.flip,
        Effect.forkChild({ startImmediately: true }),
      )
      yield* Deferred.await(pulled)
      yield* Effect.yieldNow
      expect(signal?.aborted).toBeFalse()
      yield* TestClock.adjust(Duration.millis(15_000))
      const error = yield* Fiber.join(fiber)
      expect(error.reason).toMatchObject({
        _tag: "Timeout",
        operation: "read",
        message: "Stream idle timeout",
        timeoutMs: 15_000,
      })
      expect(error.isRetryable).toBeTrue()
      expect(signal?.aborted).toBeTrue()
      expect((signal?.reason as Error).message).toBe("Stream idle timeout")
    }).pipe(Effect.provide(executorLayer)),
  )

  it.effect("keeps manual cancellation an interruption rather than a timeout failure", () =>
    Effect.gen(function* () {
      const pulled = yield* Deferred.make<void>()
      let signal: AbortSignal | undefined
      const fetch = fakeFetch((_input, init) => {
        signal = init?.signal ?? undefined
        return Promise.resolve(stalledSse(pulled))
      })
      const executor = yield* RequestExecutor.Service
      const fiber = yield* responseBody(executor, request, RequestExecutor.withFetch(fetch)).pipe(
        Stream.runDrain,
        Effect.forkChild({ startImmediately: true }),
      )
      yield* Deferred.await(pulled)
      yield* Effect.yieldNow
      yield* Fiber.interrupt(fiber)
      const exit = yield* Fiber.await(fiber)
      expect(Exit.isFailure(exit)).toBeTrue()
      if (Exit.isFailure(exit)) {
        expect(Cause.hasInterrupts(exit.cause)).toBeTrue()
        expect(Cause.hasFails(exit.cause)).toBeFalse()
      }
      expect(signal?.aborted).toBeTrue()
      expect((signal?.reason as Error | undefined)?.message).not.toBe("Stream idle timeout")
    }).pipe(Effect.provide(executorLayer)),
  )

  it.effect("delivers a finished stream body through the wrapped response", () =>
    Effect.gen(function* () {
      const fetch = fakeFetch(() => Promise.resolve(streamingSse()))
      const executor = yield* RequestExecutor.Service
      const body = yield* responseBody(executor, request, RequestExecutor.withFetch(fetch)).pipe(
        Stream.decodeText(),
        Stream.mkString,
      )
      expect(body).toContain('"content":"Hi"')
    }).pipe(Effect.provide(executorLayer)),
  )

  it.effect("retries an idle stream timeout and completes on the next attempt", () =>
    Effect.gen(function* () {
      let calls = 0
      const pulled = yield* Deferred.make<void>()
      const server = dynamicResponse((input) => {
        calls++
        if (calls === 1) return Effect.sync(() => input.respond(stalledSse(pulled).body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }))
        return Effect.succeed(
          input.respond(sseEvents(deltaChunk({ role: "assistant", content: "Recovered" }), finishChunk("stop")), {
            headers: { "content-type": "text/event-stream" },
          }),
        )
      })
      const fiber = yield* ai
        .generate(ai.request({ model, prompt: "Hello" }))
        .pipe(
          Effect.retry({
            while: (error) => error.reason._tag === "Timeout",
            schedule: Schedule.recurs(1),
          }),
          Effect.provide(server),
          Effect.forkChild({ startImmediately: true }),
        )
      yield* Deferred.await(pulled)
      yield* Effect.yieldNow
      yield* TestClock.adjust(Duration.millis(15_000))
      const response = yield* Fiber.join(fiber)
      expect(calls).toBe(2)
      expect(response.message).toMatchObject({
        role: "assistant",
        content: [{ type: "text", text: "Recovered" }],
      })
    }),
  )
})
