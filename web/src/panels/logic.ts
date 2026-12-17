import { soundName } from '../types.ts'
import type { Source } from '../types.ts'

export interface SoundRow {
  key: string
  name: string
  /** Folder path, shown dimmed. */
  sub: string
  source: Source
  /** Lowercase search text, underscores as spaces. */
  hay: string
  category: string
}

export function mcRow(path: string): SoundRow {
  const source: Source = { kind: 'mc', path }
  const parts = path.split('/')
  return {
    key: `mc:${path}`,
    name: soundName(source),
    sub: parts.slice(0, -1).join('/'),
    source,
    hay: path.toLowerCase().replaceAll('_', ' '),
    category: parts.length > 1 ? parts[0] : '',
  }
}

export function elRow(file: string): SoundRow {
  const source: Source = { kind: 'el', file, prompt: '' }
  return { key: `el:${file}`, name: soundName(source), sub: '', source, hay: '', category: '' }
}

export function uploadRow(file: string, label: string): SoundRow {
  const source: Source = { kind: 'upload', file, label }
  return { key: `up:${file}`, name: soundName(source), sub: '', source, hay: label.toLowerCase(), category: '' }
}

/** All words must match, any order. Underscores count as spaces. */
export function queryWords(q: string): string[] {
  return q.toLowerCase().replaceAll('_', ' ').split(/\s+/).filter(Boolean)
}

export function searchRows(rows: SoundRow[], q: string): SoundRow[] {
  const words = queryWords(q)
  if (words.length === 0) return rows
  return rows.filter(r => words.every(w => r.hay.includes(w)))
}

export function categoryCounts(rows: SoundRow[]): { name: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const r of rows) counts.set(r.category, (counts.get(r.category) ?? 0) + 1)
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name))
}

/** Rows to draw for a fixed row height. `end` is exclusive. */
export function windowRange(scrollTop: number, viewH: number, rowH: number, count: number, overscan = 4) {
  const start = Math.max(0, Math.floor(scrollTop / rowH) - overscan)
  const end = Math.min(count, Math.ceil((scrollTop + viewH) / rowH) + overscan)
  return { start, end }
}

/** Smallest scroll that brings row `index` fully into view. */
export function scrollTopToReveal(index: number, rowH: number, scrollTop: number, viewH: number): number {
  const top = index * rowH
  if (top < scrollTop) return top
  if (top + rowH > scrollTop + viewH) return top + rowH - viewH
  return scrollTop
}

export function roundTo(n: number, decimals: number): number {
  const k = 10 ** decimals
  return Math.round(n * k) / k
}

/** Typed text to a number inside min..max. null for junk. */
export function parseNumber(text: string, min: number, max: number): number | null {
  const t = text.trim().replace(',', '.').replace(/^\+/, '')
  if (t === '' || !/^-?(\d+\.?\d*|\.\d+)$/.test(t)) return null
  const n = Number(t)
  if (!Number.isFinite(n)) return null
  return Math.min(max, Math.max(min, n))
}

export const pitchToSemitones = (pitch: number): number => 12 * Math.log2(pitch)
export const semitonesToPitch = (st: number): number => 2 ** (st / 12)

/** Batch run status in plain words. Never show the raw status. */
export function runStatusWords(status: string): string {
  switch (status) {
    case 'empty': return 'No script yet'
    case 'written': return 'Script saved, not handed over'
    case 'handed-off': return 'Script ready. Video not built yet.'
    case 'done': return 'Video ready'
    default: return 'Status unknown'
  }
}

/** 83.4 -> "1:23". */
export function formatLength(seconds: number): string {
  const s = Math.round(seconds)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
