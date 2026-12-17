/** Cuts, speed changes, zooms and shakes. studio/pace.py and studio/picture.py do the same to the exported video. */
import type { Effect, OpenProject, Pace, Shot, Timeline, Word } from './types.ts'
import { newId } from './edit.ts'

export interface Range { start: number; end: number }

const sorted = (pace: Pace[]) => [...pace].sort((a, b) => a.start - b.start)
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

/** Seconds of the finished video, after cuts and speed changes. */
export function lengthAfter(t: Timeline): number {
  return t.frames / t.fps - t.pace.reduce((sum, p) => sum + ((p.end - p.start) / t.fps) * (p.rate ? 1 - 1 / p.rate : 1), 0)
}

/** When this moment is taken out: the second where the video goes on. Otherwise the moment itself. */
export function nextKept(t: Timeline, second: number): number {
  for (const p of sorted(t.pace))
    if (p.rate === 0 && second >= p.start / t.fps - 1e-6 && second < p.end / t.fps - 1e-6) second = p.end / t.fps
  return second
}

/** Silences between words that no cut or speed change touches yet. */
export function pauses(t: Timeline, words: Word[], least: number): { at: number; len: number }[] {
  const said = spoken(words)
  const out: { at: number; len: number }[] = []
  let end = 0
  said.forEach((w, i) => {
    const at = end
    const len = w.s - at
    end = Math.max(end, w.e)
    if (i && len >= least && !t.pace.some(p => overlaps(p, { start: at * t.fps, end: w.s * t.fps }))) out.push({ at, len })
  })
  return out
}

const KEEP = 0.3
export const EFFECTS_MAX = 60

/** Cut the middle out of a pause, so 0.3 seconds of it stay. null when there is nothing to gain. */
export function trimPause(t: Timeline, gap: { at: number; len: number }): Pace | null {
  const start = Math.ceil((gap.at + KEEP / 2) * t.fps)
  const end = Math.min(t.frames, Math.floor((gap.at + gap.len - KEEP / 2) * t.fps))
  return end > start ? { id: newId(), start, end, rate: 0 } : null
}

/** Why this cut or speed change cannot be made, in words for the user. */
export function refusePace(t: Timeline, r: Range, rate: number): string | null {
  if (t.pace.some(p => overlaps(p, r))) return 'Another cut or speed change is already in this part. Remove that one first.'
  const cut = t.pace.filter(p => p.rate === 0).reduce((n, p) => n + p.end - p.start, 0)
  if (rate === 0 && cut + r.end - r.start > t.frames - t.fps) return 'At least one second of the video must stay.'
  return null
}

export const addPace = (t: Timeline, p: Pace): Timeline => (refusePace(t, p, p.rate) ? t : { ...t, pace: sorted([...t.pace, p]) })
export const addEffect = (t: Timeline, x: Effect): Timeline => 
  (t.effects.length >= EFFECTS_MAX ? t : { ...t, effects: [...t.effects, x].sort((a, b) => a.start - b.start) })
/** A new version of a shot takes the place of every older one it covers, also when the shot plan moved. */
export const addShot = (t: Timeline, made: Shot): Timeline =>
  ({ ...t, shots: [...dropShots(t, made, made.clean).shots, made].sort((a, b) => a.start - b.start) })
export const dropShots = (t: Timeline, r: Range, clean: boolean): Timeline =>
  ({ ...t, shots: t.shots.filter(x => x.clean !== clean || !overlaps(x, r)) })
export const removeEdit = (t: Timeline, id: string): Timeline =>
  ({ ...t, pace: t.pace.filter(p => p.id !== id), effects: t.effects.filter(x => x.id !== id) })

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
