import { Cause } from "effect"

export const STREAM_IDLE_TIMEOUT_MS = 15_000

export const streamIdleTimeoutMs = () => {
  const raw = process.env.OPENCODE_STREAM_IDLE_TIMEOUT_MS?.trim()
  if (!raw) return STREAM_IDLE_TIMEOUT_MS
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : STREAM_IDLE_TIMEOUT_MS
}

export class StreamIdleTimeoutError extends Cause.TimeoutError {
  constructor(readonly timeoutMs: number) {
    super("Stream idle timeout")
  }
}

export const streamIdleTimeoutReason = () => new Error("Stream idle timeout")
