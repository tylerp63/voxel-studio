import { expect, test } from 'vitest'
import { addEffect, addPace, addShot, dropShots, EFFECTS_MAX, lengthAfter, nextKept, pauses, refusePace, transformAt, trimPause, viewAt, wordsNow } from './pacing.ts'
import type { Pace, Shot, Take, Timeline } from './types.ts'

const empty: Timeline = { version: 1, fps: 30, frames: 300, voice: { kind: 'voice', gain: 1, mute: false }, cues: [], importedFrom: null, captions: null, takes: [], shots: [], effects: [], pace: [] }
const pace = (id: string, from: number, to: number, rate: number): Pace => ({ id, start: from, end: to, rate })

test('cuts and speed changes shorten the video, slow parts make it longer', () => {
  expect(lengthAfter(empty)).toBe(10)
  expect(lengthAfter({ ...empty, pace: [pace('a', 0, 60, 0)] })).toBeCloseTo(8)
  expect(lengthAfter({ ...empty, pace: [pace('a', 0, 60, 2), pace('b', 90, 120, 0.5)] })).toBeCloseTo(10)
})

test('playback goes on after cuts that touch, and speed changes do not skip', () => {
  const t = { ...empty, pace: [pace('b', 60, 90, 0), pace('a', 30, 60, 0), pace('c', 120, 150, 2)] }
  expect(nextKept(t, 1)).toBe(3)
  expect(nextKept(t, 0.5)).toBe(0.5)
  expect(nextKept(t, 4.5)).toBe(4.5)
})

test('trimming a pause leaves 0.3 seconds of it and takes it off the list', () => {
  const words = [{ w: 'a', s: 0, e: 1 }, { w: 'b', s: 3, e: 4 }]
  const [gap] = pauses(empty, words, 0.6)
  expect(gap).toEqual({ at: 1, len: 2 })
  const cut = trimPause(empty, gap)!
  const left = 2 - (cut.end - cut.start) / 30
  expect(left).toBeGreaterThanOrEqual(0.3 - 1e-9)
  expect(left).toBeLessThan(0.3 + 2 / 30)
  expect(pauses(addPace(empty, cut), words, 0.6)).toEqual([])
})

test('parts cannot overlap and a second of video must stay', () => {
  const t = addPace(empty, pace('a', 0, 60, 0))
  expect(refusePace(t, { start: 59, end: 80 }, 2)).toMatch(/already/)
  expect(refusePace(t, { start: 60, end: 80 }, 2)).toBeNull()
  expect(refusePace(t, { start: 60, end: 271 }, 0)).toMatch(/one second/)
  expect(addPace(t, pace('b', 30, 90, 0))).toBe(t)
})

test('a rewritten line brings its own words', () => {
  const project = { words: [{ w: 'old', s: 1, e: 2, line: 1 }, { w: 'stay', s: 3, e: 4, line: 2 }] }
  const take = { line: 1, words: [{ w: 'new', s: 1.1, e: 1.5 }] } as Take
  expect(wordsNow(project, { ...empty, takes: [take] }).map(w => w.w)).toEqual(['new', 'stay'])
})

test('a zoom eases in and out, and ends with the part', () => {
  const zoom = { id: 'z', kind: 'zoom' as const, start: 30, end: 90, amount: 0.2 }
  expect(viewAt(zoom, 0.9, 30)).toBeNull()
  expect(viewAt(zoom, 1, 30)!.z).toBe(1)
  expect(viewAt(zoom, 1.125, 30)!.z).toBeCloseTo(1.1)
  expect(viewAt(zoom, 2, 30)!.z).toBeCloseTo(1.2)
  expect(viewAt(zoom, 3, 30)).toBeNull()
  expect(transformAt({ ...empty, effects: [zoom] }, 2, 9 / 16)).toContain('scale(1.2')
  expect(transformAt(empty, 2, 9 / 16)).toBe('none')
})

test('a new shot takes the place of older ones it covers, in its own layer only', () => {
  const shot = (start: number, end: number, clean: boolean, file: string): Shot => ({ start, end, clean, file })
  const t = { ...empty, shots: [shot(0, 50, false, 'a'), shot(50, 90, false, 'b'), shot(0, 60, true, 'c'), shot(90, 120, false, 'd')] }
  const next = addShot(t, shot(40, 90, false, 'new'))
  expect(next.shots.map(x => x.file)).toEqual(['c', 'new', 'd'])
  expect(dropShots(next, { start: 85, end: 95 }, false).shots.map(x => x.file)).toEqual(['c'])
})

test('a pause trimmed at the end stays inside the video, and zooms stop at the most that can be saved', () => {
  expect(trimPause(empty, { at: 9, len: 3 })!.end).toBe(300)
  const x = { id: 'z', kind: 'zoom' as const, start: 0, end: 30, amount: 0.2 }
  let t = empty
  for (let i = 0; i < EFFECTS_MAX + 5; i++) t = addEffect(t, x)
  expect(t.effects).toHaveLength(EFFECTS_MAX)
})
