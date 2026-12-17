import { describe, expect, it } from 'vitest'
import {
  categoryCounts, formatLength, mcRow, parseNumber, pitchToSemitones, queryWords, roundTo,
  runStatusWords, scrollTopToReveal, searchRows, semitonesToPitch, windowRange,
} from './logic.ts'

describe('run status', () => {
  it('says each status in plain words', () => {
    expect(runStatusWords('empty')).toBe('No script yet')
    expect(runStatusWords('written')).toBe('Script saved, not handed over')
    expect(runStatusWords('handed-off')).toBe('Script ready. Video not built yet.')
    expect(runStatusWords('done')).toBe('Video ready')
    expect(runStatusWords('weird')).toBe('Status unknown')
  })
})

const rows = ['block/anvil/land1.ogg', 'block/anvil/use.ogg', 'mob/cow/say_hurt.ogg', 'step/grass1.ogg'].map(mcRow)

describe('search', () => {
  it('needs every word, in any order', () => {
    expect(searchRows(rows, 'land anvil').map(r => r.name)).toEqual(['anvil land1'])
    expect(searchRows(rows, 'anvil')).toHaveLength(2)
  })
  it('treats underscores as spaces', () => {
    expect(searchRows(rows, 'say_hurt')).toHaveLength(1)
    expect(searchRows(rows, 'cow say hurt')).toHaveLength(1)
  })
  it('returns everything for blank input and nothing for a miss', () => {
    expect(searchRows(rows, '  ')).toHaveLength(4)
    expect(searchRows(rows, 'zzz')).toHaveLength(0)
    expect(queryWords(' A_b  c ')).toEqual(['a', 'b', 'c'])
  })
  it('counts by first folder', () => {
    expect(categoryCounts(rows)).toEqual([{ name: 'block', count: 2 }, { name: 'mob', count: 1 }, { name: 'step', count: 1 }])
  })
})

describe('window', () => {
  it('draws the visible rows plus overscan', () => {
    expect(windowRange(0, 100, 20, 1000, 2)).toEqual({ start: 0, end: 7 })
    expect(windowRange(400, 100, 20, 1000, 2)).toEqual({ start: 18, end: 27 })
  })
  it('stops at the end', () => {
    expect(windowRange(19000, 1000, 20, 1000)).toEqual({ start: 946, end: 1000 })
    expect(windowRange(0, 100, 20, 0)).toEqual({ start: 0, end: 0 })
  })
  it('reveals a row with the least scrolling', () => {
    expect(scrollTopToReveal(5, 20, 0, 100)).toBe(20)
    expect(scrollTopToReveal(1, 20, 100, 100)).toBe(20)
    expect(scrollTopToReveal(2, 20, 0, 100)).toBe(0)
  })
})

describe('numbers', () => {
  it('parses and clamps', () => {
    expect(parseNumber('1.5', 0, 10)).toBe(1.5)
    expect(parseNumber(' 2,5 ', 0, 10)).toBe(2.5)
    expect(parseNumber('+3', -24, 24)).toBe(3)
    expect(parseNumber('-99', -24, 24)).toBe(-24)
    expect(parseNumber('99', 0, 10)).toBe(10)
    expect(parseNumber('.5', 0, 1)).toBe(0.5)
  })
  it('ignores junk', () => {
    for (const t of ['', ' ', 'abc', '1e3', '1.2.3', '-', 'Infinity', '--1']) expect(parseNumber(t, 0, 10)).toBeNull()
  })
  it('rounds', () => {
    expect(roundTo(0.4 * 100, 0)).toBe(40)
    expect(roundTo(1.23456, 3)).toBe(1.235)
  })
  it('converts semitones both ways', () => {
    expect(semitonesToPitch(12)).toBe(2)
    expect(semitonesToPitch(-24)).toBe(0.25)
    expect(semitonesToPitch(24)).toBe(4)
    expect(pitchToSemitones(1)).toBe(0)
    expect(roundTo(pitchToSemitones(semitonesToPitch(7.3)), 1)).toBe(7.3)
  })
  it('formats m:ss', () => {
    expect(formatLength(83.4)).toBe('1:23')
    expect(formatLength(5)).toBe('0:05')
    expect(formatLength(59.6)).toBe('1:00')
  })
})
