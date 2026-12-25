import { fallbackGlyph, shouldFallbackGlyphs } from "../ui/glyphs"

export const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]

const rendered = new WeakMap<readonly string[], string[]>()

function renderedFrames(frames: readonly string[]) {
  if (!shouldFallbackGlyphs()) return frames
  let cached = rendered.get(frames)
  if (!cached) {
    cached = frames.map((frame) => [...frame].map((char) => fallbackGlyph(char.codePointAt(0)!) ?? char).join(""))
    rendered.set(frames, cached)
  }
  return cached
}

export function advanceSpinnerFrame(frames: readonly string[], current: number, ticks: number) {
  const count = frames.length
  if (ticks <= 0 || count === 0) return current
  let next = (current + ticks) % count
  if (count <= 2) return next
  const glyphs = renderedFrames(frames)
  for (let tried = 0; tried < count && glyphs[next] === glyphs[current]; tried++) {
    next = (next + 1) % count
  }
  return next
}
