/** The clips in their order, and every edit on them. studio/track.py does the same to the exported video.
 *  Sounds, captions and zooms stay tied to the original video ("source" seconds); the playhead is in finished seconds. */
import { clock, newId } from './edit.ts'
import type { Clip, Cue, Timeline } from './types.ts'

const FPS = 60                       // of the finished video: every clip fills whole frames of it
const BED = 3                        // studio/cues.py: a longer sound is a background, and follows the new length
const EPS = 1e-6
export const CLIPS_MAX = 400
const FRAMES_MAX = 200_000
export const HOLD_MAX = 18_000

/** at and len are finished seconds, a and b source seconds. A freeze frame has a equal to b. */
export interface Part { a: number; b: number; at: number; len: number; rate: number; hold: boolean }
export interface Placed { clip: Clip; at: number; len: number }
export interface Span { at: number; end: number; from: number; to: number }
/** skip: seconds of the sound that are not heard because the clip starts later. cut: it stops before its own end. */
export interface Heard { at: number; len: number; skip: number; cut: boolean }

const out = (p: Part, second: number) => p.at + p.len * (p.b > p.a ? Math.min(1, Math.max(0, (second - p.a) / (p.b - p.a))) : Number(second >= p.a))
export const lengthOf = (c: Clip) => c.hold || (c.end - c.start) / c.rate

export class Track {
  readonly clips: Placed[] = []
  /** Clips that only were split are one part. */
  readonly parts: Part[] = []
  readonly seconds: number
  readonly fades: { kind: 'in' | 'out'; at: number; len: number }[] = []
  private runs: Part[][] = []

  constructor(clips: Clip[], fps: number) {
    let frame = 0
    for (const clip of clips) {
      const frames = Math.max(1, Math.round((lengthOf(clip) / fps) * FPS))
      const at = frame / FPS
      const len = frames / FPS
      const fadeIn = Math.min(frames, Math.round(clip.fadeIn * FPS))
      const fadeOut = Math.min(frames - fadeIn, Math.round(clip.fadeOut * FPS))
      if (fadeIn) this.fades.push({ kind: 'in', at, len: fadeIn / FPS })
      if (fadeOut) this.fades.push({ kind: 'out', at: at + (frames - fadeOut) / FPS, len: fadeOut / FPS })
      this.clips.push({ clip, at, len })
      const p: Part = { a: clip.start / fps, b: (clip.hold ? clip.start : clip.end) / fps, at, len, rate: clip.rate, hold: clip.hold > 0 }
      const last = this.parts.at(-1)
      if (last && !last.hold && !p.hold && last.b === p.a && last.rate === p.rate) this.parts[this.parts.length - 1] = { ...last, b: p.b, len: at + len - last.at }
      else this.parts.push(p)
      frame += frames
    }
    this.seconds = frame / FPS
    for (const p of this.parts) {
      const run = this.runs.at(-1)
      if (run && p.a >= run[run.length - 1].b) run.push(p)
      else this.runs.push([p])
    }
  }

  /** What is on screen at this finished second. */
  locate(t: number): { index: number; part: Part; second: number } {
    const found = this.parts.findIndex(p => t < p.at + p.len - EPS)
    const index = found < 0 ? this.parts.length - 1 : found
    const part = this.parts[index]
    const last = Math.max(part.a, part.b - 0.5 / FPS)                 // at the very end its last picture stays
    return { index, part, second: part.hold ? part.a : Math.min(last, part.a + (Math.max(0, t - part.at) / part.len) * (part.b - part.a)) }
  }

  clipAt(t: number): number {
    const i = this.clips.findIndex(p => t < p.at + p.len - EPS)
    return i < 0 ? this.clips.length - 1 : i
  }

  /** Where a source moment is shown first, or null when it is taken out. */
  place(second: number): number | null {
    const p = this.parts.find(x => (x.hold ? Math.abs(second - x.a) < EPS : second >= x.a - EPS && second < x.b - EPS))
    return p ? out(p, p.hold ? -1 : second) : null
  }

  /** The same, and when it is taken out the next moment that is shown. */
  near(second: number): number {
    const later = this.parts.filter(p => p.a >= second).sort((x, y) => x.a - y.a)[0]
    return this.place(second) ?? later?.at ?? Math.max(0, this.seconds - 1 / FPS)
  }

  /** Every stretch of the finished video that shows something of this part of the source. */
  spans(from: number, to: number): Span[] {
    const all: Span[] = []
    for (const p of this.parts) {
      const a = Math.max(from, p.a)
      const b = p.hold ? a : Math.min(to, p.b)
      if (p.hold ? p.a < from - EPS || p.a >= to - EPS : b - a < EPS) continue
      const at = p.hold ? p.at : out(p, a)
      const end = p.hold ? p.at + p.len : out(p, b)
      const last = all.at(-1)
      if (last && Math.abs(last.end - at) < EPS && Math.abs(last.to - a) < EPS) Object.assign(last, { end, to: b })
      else all.push({ at, end, from: a, to: b })
    }
    return all
  }

  /** Where this sound is heard. studio/cues.py events follows the same rules. */
  heard(c: Pick<Cue, 'frame'>, fps: number, seconds: number): Heard[] {
    const begin = c.frame / fps
    const end = begin + seconds
    const all: Heard[] = []
    this.runs.forEach((run, i) => {
      const part = run.find(p => begin < p.b || (p.hold && Math.abs(begin - p.a) < EPS))
      if (!part) return
      const first = Math.max(begin, part.a)
      if (first >= end) return
      const to = (second: number) => out(run.find(p => second < p.b) ?? run[run.length - 1], second)
      const tail = run[run.length - 1]
      const last = i === this.runs.length - 1
      const at = part.hold ? part.at : out(part, first)         // right at a freeze frame: as the picture stops
      const left = end - first
      let len = left
      if (seconds > BED) len = Math.min(len, to(Math.min(end, tail.b)) - at + (last ? Math.max(0, end - tail.b) : 0))
      if (!last) len = Math.min(len, tail.at + tail.len - at)
      all.push({ at, len, skip: first - begin, cut: left - len > 0.01 })
    })
    return all
  }

  /** 0 is black and silent, 1 is normal. */
  light(t: number): number {
    const f = this.fades.find(x => t >= x.at && t < x.at + x.len)
    if (!f) return 1
    const k = (t - f.at) / f.len
    return f.kind === 'in' ? k : 1 - k
  }
}

const tracks = new WeakMap<Clip[], Track>()
export function trackOf(t: Timeline): Track {
  const known = tracks.get(t.clips)
  if (known) return known
  const made = new Track(t.clips, t.fps)
  tracks.set(t.clips, made)
  return made
}

/** The whole video, not shortened, moved or changed. A split alone changes nothing. */
export const untouched = (t: Timeline) =>
  t.clips[0].start === 0 && t.clips[t.clips.length - 1].end === t.frames && t.clips.every((c, i) => c.rate === 1 && !c.hold && !c.fadeIn && !c.fadeOut && (i === 0 || t.clips[i - 1].end === c.start))

/** Why these clips cannot be used, in words for the user. The server has the same limits. */
export function refuse(t: Timeline): string | null {
  const frames = t.clips.reduce((n, c) => n + lengthOf(c), 0)
  if (!t.clips.length || (!untouched(t) && frames < t.fps - EPS)) return 'At least one second of the video must stay.'
  if (t.clips.length > CLIPS_MAX) return `A video can have ${CLIPS_MAX} clips.`
  return frames > FRAMES_MAX ? 'The video would get too long.' : null
}

// ---- edits. Times are finished seconds
export const patchClips = (t: Timeline, ids: ReadonlySet<string>, patch: (c: Clip) => Partial<Clip>): Timeline =>
  ({ ...t, clips: t.clips.map(c => (ids.has(c.id) ? { ...c, ...patch(c) } : c)) })
export const removeClips = (t: Timeline, ids: ReadonlySet<string>): Timeline => ({ ...t, clips: t.clips.filter(c => !ids.has(c.id)) })

/** Cut here. The number is the clip that starts here now. */
export function splitAt(t: Timeline, second: number): [Timeline, number] {
  const { clips } = trackOf(t)
  const i = clips.findIndex(p => second < p.at + p.len - EPS)
  if (i < 0) return [t, clips.length]
  const { clip, at } = clips[i]
  const all = clip.hold || clip.end - clip.start
  const k = Math.round((second - at) * t.fps * clip.rate)
  if (k <= 0) return [t, i]
  if (k >= all) return [t, i + 1]
  const left: Clip = { ...clip, fadeOut: 0, ...(clip.hold ? { hold: k } : { end: clip.start + k }) }
  const right: Clip = { ...clip, id: newId(), fadeIn: 0, ...(clip.hold ? { hold: all - k } : { start: clip.start + k }) }
  return [{ ...t, clips: t.clips.toSpliced(i, 1, left, right) }, i + 1]
}

/** The same video with a cut at both ends, and which clips are in between. */
function between(t: Timeline, from: number, to: number): [Timeline, ReadonlySet<string>] {
  const [one, i] = splitAt(t, from)
  const [two, j] = splitAt(one, to)
  return [two, new Set(two.clips.slice(i, j).map(c => c.id))]
}
export const cutRange = (t: Timeline, from: number, to: number): Timeline => {
  const [next, ids] = between(t, from, to)
  return ids.size ? removeClips(next, ids) : t
}
export const speedRange = (t: Timeline, from: number, to: number, rate: number): Timeline => {
  const [next, ids] = between(t, from, to)
  return setRate(next, ids, rate)
}
/** A freeze frame has a length, not a speed. */
export const setRate = (t: Timeline, ids: ReadonlySet<string>, rate: number) => patchClips(t, ids, c => (c.hold ? {} : { rate }))

/** Copies, so the same clip can be pasted twice. */
export function insertClips(t: Timeline, clips: Clip[], second: number): [Timeline, Clip[]] {
  const made = clips.map(c => ({ ...c, id: newId() }))
  const [next, i] = splitAt(t, second)
  return [{ ...next, clips: next.clips.toSpliced(i, 0, ...made) }, made]
}

/** The picture here stands still for a second, and then goes on. */
export function freezeAt(t: Timeline, second: number): [Timeline, Clip] {
  const track = trackOf(t)
  const { clip, at } = track.clips[track.clipAt(second)]
  const start = clip.hold ? clip.start : Math.min(clip.end - 1, Math.floor(track.locate(second).second * t.fps + 1e-3))
  const hold: Clip = { id: '', start, end: start + 1, rate: 1, hold: Math.round(t.fps), fadeIn: 0, fadeOut: 0 }
  const [next, [made]] = insertClips(t, [hold], clip.hold ? second : at + (start - clip.start) / clip.rate / t.fps)
  return [next, made]
}

/** Copies right after the last of them. */
export function duplicateClips(t: Timeline, ids: ReadonlySet<string>): [Timeline, Clip[]] {
  const made = t.clips.filter(c => ids.has(c.id)).map(c => ({ ...c, id: newId() }))
  return [{ ...t, clips: t.clips.toSpliced(t.clips.findLastIndex(c => ids.has(c.id)) + 1, 0, ...made) }, made]
}

/** index: the place in the list as it is now, before they are taken out of it. */
export function moveClips(t: Timeline, ids: ReadonlySet<string>, index: number): Timeline {
  const stay = (c: Clip) => !ids.has(c.id)
  const clips = [...t.clips.slice(0, index).filter(stay), ...t.clips.filter(c => ids.has(c.id)), ...t.clips.slice(index).filter(stay)]
  return clips.every((c, i) => c === t.clips[i]) ? t : { ...t, clips }
}

/** Drag an edge. Outwards brings back what was cut off, up to the ends of the original video. */
export function trimClip(t: Pick<Timeline, 'fps' | 'frames'>, c: Clip, side: 'start' | 'end', seconds: number): Partial<Clip> {
  const d = Math.round(seconds * t.fps * c.rate)
  if (c.hold) return { hold: Math.min(HOLD_MAX, Math.max(1, c.hold + (side === 'end' ? d : -d))) }
  return side === 'start' ? { start: Math.min(c.end - 1, Math.max(0, c.start + d)) } : { end: Math.max(c.start + 1, Math.min(t.frames, c.end + d)) }
}

/** Where a moment of the original video is now, for a list. */
export const stamp = (t: Timeline, second: number): string => {
  const at = trackOf(t).place(second)
  return at === null ? 'cut out' : clock(at)
}

/** The original frame under the playhead, inside the part that is on screen. In a freeze frame: where it starts. */
export function frameAt(t: Timeline, second: number): number {
  const { part, second: here } = trackOf(t).locate(second)
  return part.hold ? part.a * t.fps : Math.max(part.a * t.fps, Math.min(Math.round(here * t.fps), Math.ceil(part.b * t.fps - EPS) - 1))
}

/** This original frame, moved by some frames of the finished video. Where that leads nowhere it moves on in the original. */
export function nudged(t: Timeline, frame: number, by: number): number {
  const track = trackOf(t)
  const at = track.place(frame / t.fps)
  if (at === null || at + by / t.fps >= track.seconds) return frame + by
  const to = Math.round(track.locate(at + by / t.fps).second * t.fps * 1e4) / 1e4
  return to === frame ? frame + by : to
}

export const clipName = (c: Clip) => (c.hold ? 'Freeze' : c.rate === 1 ? '' : `${c.rate}x`)
