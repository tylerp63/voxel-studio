import { expect, test } from 'vitest'
import * as clip from './clips.ts'
import type { Clip, Timeline } from './types.ts'

const one = (id: string, start: number, end: number, p: Partial<Clip> = {}): Clip => ({ id, start, end, rate: 1, hold: 0, fadeIn: 0, fadeOut: 0, ...p })
const of = (...clips: Clip[]): Timeline => ({ version: 1, fps: 30, frames: 300, voice: { kind: 'voice', gain: 1, mute: false }, cues: [], importedFrom: null, captions: null, takes: [], shots: [], effects: [], clips })
const whole = of(one('v1', 0, 300))
const ranges = (t: Timeline) => t.clips.map(c => [c.start, c.end])
const set = (...ids: string[]) => new Set(ids)

test('a split alone changes nothing that is seen or heard', () => {
  const [t] = clip.splitAt(whole, 4)
  expect(ranges(t)).toEqual([[0, 120], [120, 300]])
  expect(clip.untouched(t)).toBe(true)
  expect(clip.trackOf(t).parts).toHaveLength(1)
  expect(clip.splitAt(t, 4)[0]).toBe(t)
  expect(clip.splitAt(whole, 0)[0]).toBe(whole)
})

test('a cut closes the gap and later moments come earlier', () => {
  const t = clip.cutRange(whole, 2, 5)
  const track = clip.trackOf(t)
  expect(track.seconds).toBeCloseTo(7)
  expect(track.place(6)).toBeCloseTo(3)
  expect(track.place(3)).toBeNull()
  expect(track.near(3)).toBeCloseTo(2)
  expect(track.locate(2.5).second).toBeCloseTo(5.5)
  expect(clip.stamp(t, 3)).toBe('cut out')
})

test('moved clips play in the new order, and the place counts before they are taken out', () => {
  const t = of(one('a', 0, 100), one('b', 100, 200), one('c', 200, 300))
  expect(clip.moveClips(t, set('a'), 3).clips.map(c => c.id)).toEqual(['b', 'c', 'a'])
  expect(clip.moveClips(t, set('b', 'c'), 0).clips.map(c => c.id)).toEqual(['b', 'c', 'a'])
  expect(clip.moveClips(t, set('b'), 1)).toBe(t)
  expect(clip.moveClips(t, set('b'), 2)).toBe(t)
})

test('an edge stops at the ends of the original, and a fast clip gives more of it', () => {
  expect(clip.trimClip(whole, one('a', 30, 60), 'start', -5)).toEqual({ start: 0 })
  expect(clip.trimClip(whole, one('a', 30, 60), 'start', 5)).toEqual({ start: 59 })
  expect(clip.trimClip(whole, one('a', 30, 90, { rate: 2 }), 'end', 1)).toEqual({ end: 150 })
  expect(clip.trimClip(whole, one('a', 30, 31, { hold: 30 }), 'start', -1)).toEqual({ hold: 60 })
})

test('a freeze frame adds a second on the picture under the playhead and the video goes on from there', () => {
  const [t, made] = clip.freezeAt(whole, 4.02)                       // between two frames
  expect(ranges(t)).toEqual([[0, 120], [120, 121], [120, 300]])
  expect(made.hold).toBe(30)
  const track = clip.trackOf(t)
  expect(track.seconds).toBeCloseTo(11)
  expect(track.locate(4.5).second).toBe(4)
  expect(track.locate(5.5).second).toBeCloseTo(4.5)
  expect(clip.frameAt(t, 4.5)).toBe(120)
})

test('pasting in the middle splits, and copies get names of their own', () => {
  const [t, made] = clip.insertClips(whole, [one('v1', 0, 30), one('x', 60, 90)], 5)
  expect(ranges(t)).toEqual([[0, 150], [0, 30], [60, 90], [150, 300]])
  expect(made).toHaveLength(2)
  expect(new Set(t.clips.map(c => c.id)).size).toBe(4)
  expect(ranges(clip.duplicateClips(of(one('a', 0, 100), one('b', 100, 300)), set('a'))[0])).toEqual([[0, 100], [0, 100], [100, 300]])
})

test('a sound comes along with each clip that shows it, and stops where the order jumps', () => {
  const t = of(one('b', 150, 300), one('a', 0, 60), one('b2', 150, 300))
  const heard = clip.trackOf(t).heard({ frame: 45 }, 30, 1)
  expect(heard).toHaveLength(1)                                      // a to b2 only goes forward, so it carries on there
  expect(heard[0]).toMatchObject({ skip: 0, cut: false })
  expect(heard[0].at).toBeCloseTo(6.5)
  const twice = clip.trackOf(t).heard({ frame: 285 }, 30, 2)
  expect(twice.map(h => h.at)).toEqual([expect.closeTo(4.5), expect.closeTo(11.5)])
  expect(twice[0].len).toBeCloseTo(0.5)
  expect(twice[0].cut).toBe(true)
  expect(twice[1].len).toBeCloseTo(2)
})

test('a sound right at a freeze frame starts as the picture stops', () => {
  const [t] = clip.freezeAt(whole, 4)
  expect(clip.trackOf(t).heard({ frame: 120 }, 30, 0.5)).toEqual([{ at: 4, len: 0.5, skip: 0, cut: false }])
  expect(clip.trackOf(t).heard({ frame: 121 }, 30, 0.5)[0].at).toBeCloseTo(5 + 1 / 30)
})

test('a caption is on screen through a freeze frame in its time, and in every copy', () => {
  const [t] = clip.freezeAt(whole, 4)
  expect(clip.trackOf(t).spans(3.5, 4.5)).toEqual([expect.objectContaining({ at: expect.closeTo(3.5), end: expect.closeTo(5.5) })])
  const copy = of(one('a', 0, 60), one('b', 0, 60))
  expect(clip.trackOf(copy).spans(1, 1.5).map(x => x.at)).toEqual([1, 3])
})

test('fades go between black and normal at the ends of the clip', () => {
  const track = clip.trackOf(of(one('a', 0, 300, { fadeIn: 1, fadeOut: 2 })))
  expect(track.light(0)).toBe(0)
  expect(track.light(0.5)).toBeCloseTo(0.5)
  expect(track.light(5)).toBe(1)
  expect(track.light(9)).toBeCloseTo(0.5)
})

test('a second must stay, and there is a most', () => {
  expect(clip.refuse(whole)).toBeNull()
  expect(clip.refuse(of())).toMatch(/one second/)
  expect(clip.refuse(of(one('a', 0, 29)))).toMatch(/one second/)
  expect(clip.refuse(of(...Array.from({ length: clip.CLIPS_MAX + 1 }, (_, i) => one(`${i}`, 0, 30))))).toMatch(/clips/)
})

test('an arrow key moves a sound by finished frames, over a cut and at any speed', () => {
  const cut = clip.cutRange(whole, 2, 5)
  expect(clip.nudged(cut, 59, 1)).toBe(150)
  expect(clip.nudged(cut, 150, -1)).toBe(59)
  expect(clip.nudged(of(one('a', 0, 300, { rate: 2 })), 100, 1)).toBeCloseTo(102)
  expect(clip.nudged(cut, 100, 1)).toBe(101)                         // it is cut out, so only the original is left
})
