/** Changing the captions the Studio draws. */
import { newId } from './edit.ts'
import type { Caption, Captions, Line, Take, Timeline } from './types.ts'

export const CAPTION_MAX = 80
const SHORTEST = 0.1
/** Whole characters: an emoji cut in half cannot be saved. */
export const captionText = (text: string) => Array.from(text.toUpperCase()).slice(0, CAPTION_MAX).join('')

const wordsOf = (text: string) => text.split(' ').length
/** Coloured words that still exist. */
const keepHot = (c: Caption): Caption => ({ ...c, hot: c.hot.filter(i => i < wordsOf(c.text)) })
const tenth = (n: number) => Math.round(n * 1000) / 1000

function withItems(t: Timeline, f: (items: Caption[]) => Caption[]): Timeline {
  return t.captions ? { ...t, captions: { ...t.captions, items: f(t.captions.items).sort((a, b) => a.s - b.s) } } : t
}

/** The one on screen. Like the export: where two overlap, the later one. */
export const captionAt = (c: Captions, second: number): Caption | null =>
  c.items.findLast(x => x.s <= second && second < x.e && x.text.trim() !== '') ?? null

export function patchCaption(t: Timeline, id: string, p: Partial<Caption>): Timeline {
  const end = t.frames / t.fps
  return withItems(t, items => items.map(c => {
    if (c.id !== id) return c
    const next = keepHot({ ...c, ...p })
    const s = Math.min(Math.max(0, next.s), end - SHORTEST)
    return { ...next, s: tenth(s), e: tenth(Math.min(end, Math.max(s + SHORTEST, next.e))) }
  }))
}

export const removeCaption = (t: Timeline, id: string): Timeline => withItems(t, items => items.filter(c => c.id !== id))

/** Two captions out of one, cut after the word `after`. The time is shared by the number of letters. */
export function splitCaption(t: Timeline, id: string, after: number): Timeline {
  return withItems(t, items => items.flatMap(c => {
    const words = c.text.split(' ')
    if (c.id !== id || after < 0 || after >= words.length - 1) return [c]
    const [left, right] = [words.slice(0, after + 1).join(' '), words.slice(after + 1).join(' ')]
    if (!left.trim() || !right.trim()) return [c]
    const mid = tenth(c.s + ((c.e - c.s) * left.length) / (left.length + right.length))
    return [
      { ...c, text: left, e: mid, hot: c.hot.filter(i => i <= after) },
      { ...c, id: newId(), text: right, s: mid, hot: c.hot.filter(i => i > after).map(i => i - after - 1) },
    ]
  }))
}

/** Join with the next one. Nothing happens when the text would be too long. */
export function joinCaption(t: Timeline, id: string): Timeline {
  return withItems(t, items => {
    const i = items.findIndex(c => c.id === id)
    const [a, b] = [items[i], items[i + 1]]
    if (!a || !b || a.text.length + b.text.length + 1 > CAPTION_MAX) return items
    const joined = { ...a, text: `${a.text} ${b.text}`, e: b.e, hot: [...a.hot, ...b.hot.map(n => n + wordsOf(a.text))], hotColor: a.hot.length ? a.hotColor : b.hotColor }
    return items.toSpliced(i, 2, joined)
  })
}

/** A new caption at this second, up to the next one. */
export function addCaption(t: Timeline, second: number): [Timeline, string] {
  const id = newId()
  second = Math.max(0, Math.min(second, t.frames / t.fps - SHORTEST))
  const next = t.captions?.items.find(c => c.s >= second + SHORTEST)?.s ?? t.frames / t.fps
  const like = t.captions?.items[0]
  const c: Caption = { id, s: tenth(second), e: tenth(Math.min(second + 1, next)), text: 'NEW', color: like?.color ?? '#ffffff', hot: [], hotColor: like?.hotColor ?? '#ffd23f' }
  return [withItems(t, items => [...items, c]), id]
}

export const linePrefix = (line: number) => `L${line}-`

/** A little early: a line's first word can start a hair before its row does. */
const within = (c: Caption, line: Line, nextStart: number) => c.s >= line.start - 0.002 && c.s < nextStart - 0.002

/** The captions a line had before anything was changed. */
export const originalCaptions = (c: Captions, line: Line, nextStart: number): Caption[] =>
  c.items.filter(x => within(x, line, nextStart)).map((x, i) => ({ ...x, id: `${linePrefix(line.line)}${i + 1}` }))

/** Say a line with this take, or with the original recording for null. items: its captions, when captions are editable. */
export function sayLine(t: Timeline, line: Line, nextStart: number, take: Take | null, items: Caption[] | null): Timeline {
  const next = { ...t, takes: [...t.takes.filter(x => x.line !== line.line), ...(take ? [take] : [])].sort((a, b) => a.line - b.line) }
  if (!items) return next
  const mine = linePrefix(line.line)
  // made for another line: never this line's, even when it starts a little early
  const belongs = (c: Caption) => c.id.startsWith(mine) || (!/^L\d+-/.test(c.id) && within(c, line, nextStart))
  // a long take runs into the next line, whose captions then take over
  const limit = Math.min(nextStart, t.frames / t.fps)
  const fit = items.filter(c => c.s < limit).map(c => ({ ...c, e: Math.min(c.e, limit) }))
  return withItems(next, old => [...old.filter(c => !belongs(c)), ...fit])
}
