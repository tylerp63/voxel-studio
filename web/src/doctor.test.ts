import { describe, expect, it } from 'vitest'
import { applySuggestion, clockLabel, suggest } from './doctor.ts'
import type { Cue, Timeline } from './types.ts'

const voice = { kind: 'voice' as const, gain: 1, mute: false }

function cue(id: string, frame: number, extra: Partial<Cue> = {}): Cue {
  return {
    id, frame, source: { kind: 'mc', path: 'block/stone/step1.ogg' },
    pitch: 1, offset: 0, dur: 0.2, fadeIn: 0, fadeOut: 0, muffle: 0, level: 0.4, duck: 1, mute: false, lane: 0,
    ...extra,
  }
}

function timeline(cues: Cue[], frames = 300): Timeline {
  return { version: 1, fps: 30, frames, voice, cues, importedFrom: null, captions: null, takes: [], shots: [], effects: [], clips: [{ id: 'v1', start: 0, end: frames, rate: 1, hold: 0, fadeIn: 0, fadeOut: 0 }] }
}

describe('suggest', () => {
  it('flags a quiet opening and leaves the timeline alone', () => {
    const t = timeline([cue('a', 90)])
    const cards = suggest(t, [])
    expect(cards.map(c => c.id)).toEqual(['quiet-open'])
    expect(cards[0].apply).toBeNull()
    expect(applySuggestion(t, cards[0])).toBe(t)
  })

  it('does not flag an opening that already has a sound', () => {
    expect(suggest(timeline([cue('a', 10)]), []).some(c => c.id === 'quiet-open')).toBe(false)
  })

  it('drops only the extra copy of a stacked sound', () => {
    const t = timeline([cue('a', 30), cue('b', 30), cue('c', 40, { source: { kind: 'upload', file: 'aa.wav', label: 'hit.wav' } })])
    const card = suggest(t, []).find(c => c.id === 'dup:a')
    expect(card?.apply).toEqual({ kind: 'drop', ids: ['b'] })
    const next = applySuggestion(t, card!)
    expect(next.cues.map(c => c.id)).toEqual(['a', 'c'])
  })

  it('moves a sound that starts after the video', () => {
    const t = timeline([cue('a', 0), cue('late', 400)], 90)
    const card = suggest(t, []).find(c => c.id === 'past:late')
    expect(card?.apply).toEqual({ kind: 'move', id: 'late', frame: 89 })
    expect(applySuggestion(t, card!).cues.find(c => c.id === 'late')?.frame).toBe(89)
  })

  it('notes a fast caption and a long pause without an apply button', () => {
    const words = [
      { w: 'one', s: 1, e: 1.15 }, { w: 'two', s: 1.16, e: 1.3 }, { w: 'three', s: 1.31, e: 1.45 }, { w: 'four', s: 1.46, e: 1.6 },
      { w: 'later', s: 4, e: 4.3 },
    ]
    const cards = suggest(timeline([cue('a', 0)]), words)
    const cramp = cards.find(c => c.id.startsWith('cramp:'))
    const gap = cards.find(c => c.id.startsWith('gap:'))
    expect(cramp?.apply).toBeNull()
    expect(cramp?.detail).toContain('one two three four')
    expect(gap?.apply).toBeNull()
    expect(gap && gap.detail).toContain('2.4')
  })

  it('flags five sounds that start together', () => {
    const cues = [0, 1, 2, 3, 4].map(n => cue(`s${n}`, 0, { lane: n, source: { kind: 'mc', path: `block/stone/step${n}.ogg` } }))
    const card = suggest(timeline(cues), []).find(c => c.id.startsWith('pile:'))
    expect(card?.title).toBe('5 sounds start together')
    expect(card?.apply).toBeNull()
    expect(card?.cueIds).toEqual(['s0', 's1', 's2', 's3', 's4'])
  })

  it('formats a clock', () => {
    expect(clockLabel(83.4)).toBe('1:23.4')
    expect(clockLabel(5)).toBe('0:05.0')
  })
})
