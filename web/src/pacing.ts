/** Pauses, zooms, shakes and new shots. studio/picture.py draws the same zooms and shakes in the exported video. */
import { cutRange, trackOf } from './clips.ts'
import { newId } from './edit.ts'
import type { Effect, OpenProject, Shot, Timeline, Word } from './types.ts'

export interface Range { start: number; end: number }

export const overlaps = (a: Range, b: Range) => a.start < b.end && b.start < a.end

export function spoken(words: Word[]): Word[] {
  return words.filter(w => w.w.trim() !== '' && w.e > w.s).sort((a, b) => a.s - b.s || a.e - b.e)
}

/** The words as they are said now: rewritten lines replace the original ones. */
export function wordsNow(project: Pick<OpenProject, 'words'>, t: Timeline): Word[] {
  if (!t.takes.length) return project.words
  const gone = new Set(t.takes.map(x => x.line))
  return spoken([...project.words.filter(w => w.line === null || !gone.has(w.line)), ...t.takes.flatMap(x => x.words)])
}

/** Silences between words, in finished seconds. A freeze frame is quiet on purpose. */
export function pauses(t: Timeline, words: Word[], least: number): { at: number; len: number }[] {
  const track = trackOf(t)
  const said = spoken(words.flatMap(w => track.spans(w.s, w.e).map(x => ({ w: w.w, s: x.at, e: x.end }))))
  const out: { at: number; len: number }[] = []
  let end = 0
  said.forEach((w, i) => {
    const at = end
    const len = w.s - at
    end = Math.max(end, w.e)
    if (i && len >= least && !track.parts.some(p => p.hold && p.at < w.s && at < p.at + p.len)) out.push({ at, len })
  })
  return out
}

const KEEP = 0.3
export const EFFECTS_MAX = 60

/** Cut the middle out of a pause, so 0.3 seconds of it stay. The same timeline when there is nothing to gain. */
export function trimPause(t: Timeline, gap: { at: number; len: number }): Timeline {
  const from = Math.ceil((gap.at + KEEP / 2) * t.fps - 1e-6) / t.fps
  const to = Math.floor((gap.at + gap.len - KEEP / 2) * t.fps + 1e-6) / t.fps
  return to > from ? cutRange(t, from, to) : t
}

/** range: finished frames. It lies on the source, so it stays with the picture when clips move. */
export function addEffect(t: Timeline, range: Range, kind: Effect['kind'], amount: number): Timeline {
  const parts: Range[] = []
  for (const p of trackOf(t).parts) {
    const from = Math.max(range.start / t.fps, p.at)
    const to = Math.min(range.end / t.fps, p.at + p.len)
    if (p.hold || to <= from) continue
    const start = Math.round((p.a + (from - p.at) * p.rate) * t.fps)
    const end = Math.min(t.frames, Math.round((p.a + (to - p.at) * p.rate) * t.fps))
    const last = parts.at(-1)
    if (last?.end === start) last.end = end
    else if (end > start) parts.push({ start, end })
  }
  if (!parts.length || t.effects.length + parts.length > EFFECTS_MAX) return t
  return { ...t, effects: [...t.effects, ...parts.map(p => ({ id: newId(), kind, ...p, amount }))].sort((a, b) => a.start - b.start) }
}
export const removeEffect = (t: Timeline, id: string): Timeline => ({ ...t, effects: t.effects.filter(x => x.id !== id) })

/** A new version of a shot takes the place of every older one it covers, also when the shot plan moved. */
export const addShot = (t: Timeline, made: Shot): Timeline =>
  ({ ...t, shots: [...dropShots(t, made, made.clean).shots, made].sort((a, b) => a.start - b.start) })
export const dropShots = (t: Timeline, r: Range, clean: boolean): Timeline =>
  ({ ...t, shots: t.shots.filter(x => x.clean !== clean || !overlaps(x, r)) })
const EASE = 0.25
/** How the picture sits at this moment: how much closer, and how far aside, as a part of its width. dy is also in widths. */
export interface View { z: number; dx: number; dy: number }

export function viewAt(x: Effect, second: number, fps: number): View | null {
  const a = x.start / fps
  const b = x.end / fps
  if (second < a || second >= b) return null
  if (x.kind === 'zoom') {
    const ease = Math.min(EASE, (b - a) / 2)
    const k = Math.min(1, Math.max(0, Math.min(second - a, b - second) / ease))
    return { z: 1 + x.amount * k * k * (3 - 2 * k), dx: 0, dy: 0 }
  }
  const u = x.amount * (1 - (second - a) / (b - a))
  return { z: 1 + 2.2 * x.amount, dx: u * Math.sin((second - a) * 2 * Math.PI * 13), dy: u * Math.sin((second - a) * 2 * Math.PI * 17 + 1) }
}

/** The CSS transform of the video element. aspect: width divided by height. */
export function transformAt(t: Timeline, second: number, aspect: number): string {
  const parts = t.effects.map(x => viewAt(x, second, t.fps)).filter(v => v !== null)
  return parts.reverse().map(v => `scale(${v.z.toFixed(4)}) translate(${(-v.dx * 100).toFixed(3)}%, ${(-v.dy * aspect * 100).toFixed(3)}%)`).join(' ') || 'none'
}
