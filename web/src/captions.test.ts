import { expect, test } from 'vitest'
import { addCaption, captionAt, captionText, joinCaption, originalCaptions, patchCaption, sayLine, splitCaption } from './captions.ts'
import type { Caption, Line, Take, Timeline } from './types.ts'

const c = (id: string, s: number, e: number, text: string, hot: number[] = []): Caption => ({ id, s, e, text, color: '#ffffff', hot, hotColor: '#ffd23f' })
const t = (items: Caption[]): Timeline => ({ version: 1, fps: 30, frames: 300, voice: { kind: 'voice', gain: 1, mute: false }, cues: [], importedFrom: null, captions: { y: 1200, size: 10, items }, takes: [], shots: [], effects: [], clips: [{ id: 'v1', start: 0, end: 300, rate: 1, hold: 0, fadeIn: 0, fadeOut: 0 }] })
const items = (x: Timeline) => x.captions!.items

test('split and join give the same caption back, colours too', () => {
  const was = t([c('a', 1, 3, 'ONE TWO SIX', [0, 2]), c('b', 3, 4, 'END')])
  const split = splitCaption(was, 'a', 0)
  expect(items(split).map(x => [x.text, x.hot])).toEqual([['ONE', [0]], ['TWO SIX', [1]], ['END', []]])
  expect(items(split)[0].e).toBe(items(split)[1].s)
  expect(items(joinCaption(split, 'a'))[0]).toEqual(items(was)[0])
  expect(items(splitCaption(was, 'b', 0))).toHaveLength(2)
})

test('joining stops at the longest text', () => {
  const was = t([c('a', 0, 1, 'X'.repeat(50)), c('b', 1, 2, 'Y'.repeat(50))])
  expect(items(joinCaption(was, 'a'))).toHaveLength(2)
})

test('fewer words drop their colour, and times stay inside the video', () => {
  const was = t([c('a', 1, 3, 'ONE TWO', [1])])
  expect(items(patchCaption(was, 'a', { text: 'ONE' }))[0].hot).toEqual([])
  const late = items(patchCaption(was, 'a', { s: 50 }))[0]
  expect(late.s).toBeLessThan(late.e)
  expect(late.e).toBeLessThanOrEqual(10)
})

test('where two overlap the later one shows, and empty ones never do', () => {
  const x = t([c('a', 0, 4, 'A'), c('b', 2, 3, 'B'), c('d', 2.5, 3, ' ')]).captions!
  expect(captionAt(x, 2.6)?.id).toBe('b')
  expect(captionAt(x, 3)?.id).toBe('a')
  expect(captionAt(x, 4)).toBeNull()
})

test('a new caption ends where the next one starts', () => {
  const [next, id] = addCaption(t([c('a', 2, 3, 'A')]), 1.5)
  expect(items(next).find(x => x.id === id)).toMatchObject({ s: 1.5, e: 2 })
})

const line: Line = { line: 2, text: 'old', s: 1, e: 2, start: 0.9, end: 2.2, room: 1.5, next: 3, takes: [] }
const take = { line: 2, text: 'new', words: [] } as unknown as Take

test('a rewritten line changes only its own captions, and going back restores them', () => {
  const was = t([c('c1', 0, 0.9, 'BEFORE'), c('c2', 1, 2, 'OLD'), c('c3', 2.9, 4, 'AFTER')])
  const said = sayLine(was, line, 2.9, take, [c('L2-1', 1, 1.5, 'NEW')])
  expect(items(said).map(x => x.text)).toEqual(['BEFORE', 'NEW', 'AFTER'])
  const back = sayLine(said, line, 2.9, null, originalCaptions(was.captions!, line, 2.9))
  expect(items(back).map(x => x.text)).toEqual(['BEFORE', 'OLD', 'AFTER'])
  expect(back.takes).toEqual([])
})

test('with the old captions in the picture only the voice changes', () => {
  const off = { ...t([]), captions: null }
  expect(sayLine(off, line, 3, take, null)).toMatchObject({ captions: null, takes: [take] })
})

test('a long take stops its captions where the next line starts, and at the end of the video', () => {
  const said = sayLine(t([]), line, 2.9, take, [c('L2-1', 1, 2.5, 'IN'), c('L2-2', 2.5, 3.4, 'OVER'), c('L2-3', 3.4, 4, 'GONE')])
  expect(items(said).map(x => [x.text, x.e])).toEqual([['IN', 2.5], ['OVER', 2.9]])
  expect(items(sayLine(t([]), line, Infinity, take, [c('L2-1', 9.5, 10.4, 'END')]))[0].e).toBe(10)
})

test('a caption added at the very end can be seen, and a split never leaves an empty side', () => {
  const [next, id] = addCaption(t([]), 10)
  const made = items(next).find(x => x.id === id)!
  expect(made.e - made.s).toBeCloseTo(0.1)
  expect(items(splitCaption(t([c('a', 1, 2, ' WORD')]), 'a', 0))).toHaveLength(1)
})

test('long text is cut between whole characters', () => {
  const cut = captionText('a'.repeat(79) + '😀😀')
  expect(cut).toBe('A'.repeat(79) + '😀')
})
