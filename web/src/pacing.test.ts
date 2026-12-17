import { expect, test } from 'vitest'
import { trackOf } from './clips.ts'
import { addEffect, addShot, dropShots, EFFECTS_MAX, pauses, transformAt, trimPause, viewAt, wordsNow } from './pacing.ts'
import type { Shot, Take, Timeline } from './types.ts'

const empty: Timeline = { version: 1, fps: 30, frames: 300, voice: { kind: 'voice', gain: 1, mute: false }, cues: [], importedFrom: null, captions: null, takes: [], shots: [], effects: [], clips: [{ id: 'v1', start: 0, end: 300, rate: 1, hold: 0, fadeIn: 0, fadeOut: 0 }] }

test('trimming a pause leaves 0.3 seconds of it and takes it off the list', () => {
  const words = [{ w: 'a', s: 0, e: 1 }, { w: 'b', s: 3, e: 4 }]
  const [gap] = pauses(empty, words, 0.6)
  expect(gap).toEqual({ at: 1, len: 2 })
  const cut = trimPause(empty, gap)
  const left = 2 - (10 - trackOf(cut).seconds)
  expect(left).toBeGreaterThanOrEqual(0.3 - 1e-9)
  expect(left).toBeLessThan(0.3 + 2 / 30)
  expect(pauses(cut, words, 0.6)).toEqual([])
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

test('zooms stop at the most that can be saved', () => {
  let t = empty
  for (let i = 0; i < EFFECTS_MAX + 5; i++) t = addEffect(t, { start: 0, end: 30 }, 'zoom', 0.2)
  expect(t.effects).toHaveLength(EFFECTS_MAX)
})

test('a zoom over a cut lies on the pictures that are shown, not on what was taken out', () => {
  const [a] = empty.clips
  const t = { ...empty, clips: [{ ...a, end: 60 }, { ...a, id: 'v2', start: 150 }] }
  expect(addEffect(t, { start: 45, end: 75 }, 'zoom', 0.2).effects.map(x => [x.start, x.end])).toEqual([[45, 60], [150, 165]])
})
