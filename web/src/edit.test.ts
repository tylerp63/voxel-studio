import { describe, expect, it } from 'vitest'
import * as e from './edit.ts'
import { DEFAULT_CUE } from './types.ts'
import type { Cue, Timeline } from './types.ts'
import { softLimit } from './engine.ts'

const cue = (id: string, frame: number, more: Partial<Cue> = {}): Cue => ({ ...DEFAULT_CUE, id, frame, lane: 0, source: { kind: 'mc', path: 'a/b.ogg' }, ...more })
const line = (...cues: Cue[]): Timeline => ({ version: 1, fps: 30, frames: 900, voice: { kind: 'voice', gain: 1, mute: false }, cues, importedFrom: null, captions: null, takes: [], shots: [], effects: [], clips: [{ id: 'v1', start: 0, end: 900, rate: 1, hold: 0, fadeIn: 0, fadeOut: 0 }] })
const ten = () => 10

describe('undo', () => {
  it('one slider drag is one step, and undo then redo returns the same timeline', () => {
    const t0 = line(cue('a', 0))
    let h = e.start(t0)
    for (let i = 1; i <= 5; i++) h = e.edit(h, e.patchCues(h.now, new Set(['a']), () => ({ level: i / 10 })), 'a level', 1000 + i * 50)
    const end = h.now
    h = e.undo(h)
    expect(h.now).toBe(t0)
    expect(e.redo(h).now).toBe(end)
  })
  it('a pause or another control starts a new step', () => {
    let h = e.start(line(cue('a', 0)))
    const to = (level: number, key: string, at: number) => (h = e.edit(h, e.patchCues(h.now, new Set(['a']), () => ({ level })), key, at))
    to(0.1, 'a level', 1000); to(0.2, 'a level', 5000); to(0.3, 'b level', 5001)
    expect(h.past).toHaveLength(3)
  })
  it('an edit that changes nothing is not a step', () => {
    const h = e.start(line(cue('a', 0)))
    expect(e.edit(h, e.patchCues(h.now, new Set(['a']), c => ({ level: c.level })))).toBe(h)
  })
  it('a new edit after undo drops the redo steps', () => {
    let h = e.start(line(cue('a', 0)))
    h = e.undo(e.edit(h, line()))
    h = e.edit(h, line(cue('b', 1)))
    expect(h.future).toEqual([])
  })
})

describe('placing sounds', () => {
  it('a new sound takes a lane where it covers nothing', () => {
    const t = line(cue('a', 0), cue('b', 5, { lane: 1 }))
    expect(e.addCue(t, { kind: 'mc', path: 'x.ogg' }, 8, 10, ten)[1].lane).toBe(2)
    expect(e.addCue(t, { kind: 'mc', path: 'x.ogg' }, 10, 10, ten)[1].lane).toBe(0)
  })
  it('copies go right after the original with new ids', () => {
    const [t, made] = e.duplicateCues(line(cue('a', 0)), new Set(['a']), ten)
    expect(t.cues[1]).toMatchObject({ id: made[0], frame: 10, lane: 0 })
    expect(made[0]).not.toBe('a')
  })
  it('snaps to the nearest point in reach only', () => {
    expect(e.snap(10, [4, 12, 9], 3)).toBe(9)
    expect(e.snap(10, [4, 20], 3)).toBe(10)
  })
})

describe('trimming', () => {
  it('the left edge keeps the rest of the sound in place', () => {
    const c = cue('a', 30, { dur: 1 })
    expect(e.trimStart(c, 1, 0.5, line())).toEqual({ frame: 45, offset: 0.5, dur: 0.5 })
  })
  it('the left edge stops at the start of the sound and before its end', () => {
    expect(e.trimStart(cue('a', 30, { offset: 0.2 }), 1, -5, line())).toMatchObject({ frame: 24, offset: 0 })
    expect(e.trimStart(cue('a', 30), 1, 5, line()).offset).toBeCloseTo(0.98)
  })
  it('at the end of the video the left edge stops, and what you hear still stays in place', () => {
    const p = e.trimStart(cue('a', 895, { dur: 2 }), 2, 0.5, line())
    expect(p.frame).toBeCloseTo(899)
    expect(p.offset).toBeCloseTo(4 / 30)
    expect(p.dur).toBeCloseTo(2 - 4 / 30)
  })
  it('the left edge of a tiny sound does not jump back', () => {
    expect(e.trimStart(cue('a', 30), 0.01, 0.5, line()).frame).toBe(30)
  })
  it('the right edge returns to the natural length', () => {
    expect(e.trimEnd(1, -0.4, 1)).toEqual({ dur: 0.6 })
    expect(e.trimEnd(0.6, 0.395, 1)).toEqual({ dur: null })
    expect(e.trimEnd(1, -9, 1).dur).toBeGreaterThan(0)
  })
})

it('the preview limiter matches the mixer', () => {
  expect(softLimit(0.5)).toBe(0.5)
  expect(softLimit(-1)).toBeCloseTo(-(0.8 + 0.17 * Math.tanh(0.2 / 0.17)), 12)
  expect(softLimit(50)).toBeCloseTo(0.97, 12)
})
