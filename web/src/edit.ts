import { DEFAULT_CUE, soundName } from './types.ts'
import type { Cue, Source, Timeline } from './types.ts'

function isMusic(c: Cue): boolean {
  if (c.source.kind === 'mc') {
    const folder = c.source.path.split('/')[0].toLowerCase()
    return folder === 'music' || folder === 'musics'
  }
  const name = soundName(c.source).toLowerCase()
  return name.includes('music') && !name.includes('no music')
}

/** Undo history. Each step is a whole timeline: they share the cues that did not change. */
export interface History {
  past: Timeline[]
  now: Timeline
  future: Timeline[]
  /** Edits with the same key close together are one undo step (a slider drag, a move). */
  key: string
  at: number
}

const GROUP_MS = 900
const LIMIT = 300

export const start = (now: Timeline): History => ({ past: [], now, future: [], key: '', at: 0 })

export function edit(h: History, now: Timeline, key = '', at = Date.now()): History {
  if (now === h.now) return h
  const grouped = key !== '' && key === h.key && at - h.at < GROUP_MS && h.past.length > 0
  return { past: grouped ? h.past : [...h.past, h.now].slice(-LIMIT), now, future: [], key, at }
}

export function undo(h: History): History {
  const now = h.past.at(-1)
  return now ? { past: h.past.slice(0, -1), now, future: [h.now, ...h.future], key: '', at: 0 } : h
}

export function redo(h: History): History {
  const [now, ...future] = h.future
  return now ? { past: [...h.past, h.now], now, future, key: '', at: 0 } : h
}

export function patchCues(t: Timeline, ids: ReadonlySet<string>, patch: (c: Cue) => Partial<Cue>): Timeline {
  let changed = false
  const cues = t.cues.map(c => {
    if (!ids.has(c.id)) return c
    const p = patch(c)
    if (!(Object.keys(p) as (keyof Cue)[]).some(k => p[k] !== c[k])) return c
    changed = true
    const next = { ...c, ...p }
    return { ...next, frame: Math.min(t.frames - 1, Math.max(0, next.frame)) }     // a sound never leaves the video
  })
  return changed ? { ...t, cues } : t
}

export const removeCues = (t: Timeline, ids: ReadonlySet<string>): Timeline =>
  t.cues.some(c => ids.has(c.id)) ? { ...t, cues: t.cues.filter(c => !ids.has(c.id)) } : t

export const MAX_LANE = 60

/** The first lane from `from` down with room for a sound of `frames` at `frame`. */
export function freeLane(cues: Cue[], frame: number, frames: number, lengthOf: (c: Cue) => number, isMusic?: (c: Cue) => boolean, from = 0): number {
  for (let lane = from; lane < MAX_LANE; lane++)
    if (!cues.some(c => c.lane === lane && (!isMusic || !isMusic(c)) && c.frame < frame + frames && frame < c.frame + lengthOf(c))) return lane
  return MAX_LANE
}

export const newId = () => `u${crypto.randomUUID().slice(0, 8)}`

export function addCue(t: Timeline, source: Source, frame: number, frames: number, lengthOf: (c: Cue) => number): [Timeline, Cue] {
  const cue: Cue = { ...DEFAULT_CUE, id: newId(), source, frame, lane: freeLane(t.cues, frame, frames, lengthOf, source.kind === 'mc' ? isMusic : undefined) }
  return [{ ...t, cues: [...t.cues, cue] }, cue]
}

export function duplicateCues(t: Timeline, ids: ReadonlySet<string>, lengthOf: (c: Cue) => number): [Timeline, string[]] {
  const cues = [...t.cues]
  const made: string[] = []
  for (const c of t.cues) {
    if (!ids.has(c.id)) continue
    const frame = Math.min(c.frame + lengthOf(c), t.frames - 1)
    const copy = { ...c, id: newId(), frame, lane: freeLane(cues, frame, lengthOf(c), lengthOf, undefined, c.lane) }
    cues.push(copy)
    made.push(copy.id)
  }
  return [{ ...t, cues }, made]
}

/** Copies, with the first of them at this frame. */
export function pasteCues(t: Timeline, copied: Cue[], frame: number, lengthOf: (c: Cue) => number): [Timeline, string[]] {
  const cues = [...t.cues]
  const first = Math.min(...copied.map(c => c.frame))
  const made = copied.map(c => {
    const at = Math.min(t.frames - 1, frame + c.frame - first)
    const copy = { ...c, id: newId(), frame: at, lane: freeLane(cues, at, lengthOf(c), lengthOf, undefined, c.lane) }
    cues.push(copy)
    return copy.id
  })
  return [{ ...t, cues }, made]
}

/** The nearest snap point within reach, or the value itself. */
export function snap(value: number, points: number[], reach: number): number {
  let best = value
  let gap = reach
  for (const p of points) {
    const d = Math.abs(p - value)
    if (d <= gap) [best, gap] = [p, d]
  }
  return best
}

const MIN_SECONDS = 0.02
const MAX_SECONDS = 600

/** Drag the left edge: the sound starts later, and what you still hear stays where it was. rate: the speed of the picture there. */
export function trimStart(c: Cue, seconds: number, deltaSeconds: number, t: Pick<Timeline, 'fps' | 'frames'>, rate = 1): Partial<Cue> {
  const { fps } = t
  const least = Math.max(-c.offset, -c.frame / fps / rate, c.dur === null ? -Infinity : c.dur - MAX_SECONDS)
  const most = Math.max(0, Math.min(seconds - MIN_SECONDS, (t.frames - 1 - c.frame) / fps / rate, MAX_SECONDS - c.offset))
  const d = Math.min(Math.max(deltaSeconds, least), most)
  return { frame: c.frame + d * fps * rate, offset: Math.max(0, c.offset + d), dur: c.dur === null ? null : c.dur - d }
}

/** Drag the right edge. Going back to the natural length forgets the trim. */
export function trimEnd(seconds: number, deltaSeconds: number, natural: number | null): Partial<Cue> {
  const dur = Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, seconds + deltaSeconds))
  return { dur: natural !== null && Math.abs(dur - natural) < MIN_SECONDS ? null : dur }
}

export function clock(seconds: number): string {
  const s = Math.max(0, seconds)
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, '0')}`
}
