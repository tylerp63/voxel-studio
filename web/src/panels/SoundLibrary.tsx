import { useEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { api } from '../api.ts'
import type { Sounds, Source } from '../types.ts'
import { SoundList } from './SoundList.tsx'
import { categoryCounts, elRow, mcRow, parseNumber, searchRows } from './logic.ts'
import type { SoundRow } from './logic.ts'
import { usePreview } from './usePreview.ts'
import './panels.css'

type Tab = 'mc' | 'el'
type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: Sounds }

const message = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')

export function SoundLibrary({ swapping, onPick, onCancelSwap }: {
  swapping: string | null
  onPick: (source: Source) => void
  onCancelSwap: () => void
}) {
  const [tab, setTab] = useState<Tab>('mc')
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const preview = usePreview()

  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    api.sounds().then(
      data => { if (live) setLoad({ status: 'ready', data }) },
      (e: unknown) => { if (live) setLoad({ status: 'error', message: message(e) }) },
    )
    return () => { live = false }
  }, [attempt])

  const fetchSounds = () => { setLoad({ status: 'loading' }); setAttempt(n => n + 1) }

  const data = load.status === 'ready' ? load.data : null
  const mcRows = useMemo(() => (data ? data.mc.map(mcRow) : []), [data])
  const elRows = useMemo(() => (data ? data.el.map(elRow) : []), [data])
  const found = useMemo(() => searchRows(mcRows, query), [mcRows, query])
  const counts = useMemo(() => categoryCounts(found), [found])
  const shown = useMemo(() => (category ? found.filter(r => r.category === category) : found), [found, category])

  const select = (row: SoundRow) => { setSelectedKey(row.key); preview.play(row.key, row.source) }
  const toggle = (row: SoundRow) => (preview.playing === row.key ? preview.stop() : select(row))
  const add = (row: SoundRow) => { preview.stop(); onPick(row.source) }
  const addLabel = swapping === null ? 'Add' : 'Use'

  function switchTab(next: Tab) {
    if (next === tab) return
    preview.stop()
    setSelectedKey(null)
    setTab(next)
  }
  function onTabKey(e: KeyboardEvent) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    e.stopPropagation()
    switchTab(tab === 'mc' ? 'el' : 'mc')
    requestAnimationFrame(() => document.getElementById(`lib-tab-${tab === 'mc' ? 'el' : 'mc'}`)?.focus())
  }

  async function made(source: Source) {
    if (source.kind !== 'el') return
    const row: SoundRow = { ...elRow(source.file), source }
    try { setLoad({ status: 'ready', data: await api.sounds() }) } catch { /* keep the old list */ }
    setSelectedKey(row.key)
    preview.play(row.key, source)
  }

  return (
    <section className="lib" aria-label="Sound library">
      {swapping !== null && (
        <div className="lib-banner" role="status">
          <span>Pick a replacement for <strong>{swapping}</strong></span>
          <button type="button" onClick={onCancelSwap}>Cancel</button>
        </div>
      )}
      <div className="lib-tabs" role="tablist" aria-label="Sound source" onKeyDown={onTabKey}>
        {([['mc', 'Minecraft'], ['el', 'Made with AI']] as const).map(([id, text]) => (
          <button
            key={id}
            id={`lib-tab-${id}`}
            type="button"
            role="tab"
            aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1}
            className="lib-tab"
            onClick={() => switchTab(id)}
          >
            {text}
          </button>
        ))}
      </div>

      {load.status === 'loading' && <p className="lib-empty dim" role="status">Loading sounds...</p>}
      {load.status === 'error' && (
        <div className="lib-empty" role="alert">
          <p className="error">{load.message}</p>
          <button type="button" onClick={fetchSounds}>Retry</button>
        </div>
      )}

      {data && tab === 'mc' && (
        <>
          <div className="lib-tools">
            <input
              type="search"
              aria-label="Search sounds"
              placeholder="Search sounds"
              value={query}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={e => e.stopPropagation()}
            />
            <select aria-label="Category" value={category} onChange={e => setCategory(e.target.value)}>
              <option value="">All ({found.length})</option>
              {category && !counts.some(c => c.name === category) && <option value={category}>{category} (0)</option>}
              {counts.map(c => <option key={c.name} value={c.name}>{c.name || 'other'} ({c.count})</option>)}
            </select>
          </div>
          <SoundList
            key={`${query}|${category}`}
            label="Minecraft sounds"
            rows={shown}
            selectedKey={selectedKey}
            playingKey={preview.playing}
            addLabel={addLabel}
            emptyText={mcRows.length === 0 ? 'No sounds found.' : 'Nothing matches. Try fewer words.'}
            onSelect={select}
            onToggle={toggle}
            onAdd={add}
          />
        </>
      )}

      {data && tab === 'el' && (
        <>
          {data.canGenerate
            ? <MakeSound onMade={made} />
            : <p className="lib-note dim">ElevenLabs is not connected. Sounds made earlier still work.</p>}
          <SoundList
            label="Sounds made with AI"
            rows={elRows}
            selectedKey={selectedKey}
            playingKey={preview.playing}
            addLabel={addLabel}
            emptyText="No sounds made yet."
            onSelect={select}
            onToggle={toggle}
            onAdd={add}
          />
        </>
      )}
      {preview.failed && <p className="lib-note error" role="alert">That sound could not be played.</p>}
    </section>
  )
}

type Phase = 'idle' | 'confirm' | 'running'

function MakeSound({ onMade }: { onMade: (source: Source) => void }) {
  const [prompt, setPrompt] = useState('')
  const [seconds, setSeconds] = useState('2')
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)

  const length = parseNumber(seconds, 0.5, 10) ?? 2
  const ready = prompt.trim() !== ''

  async function run() {
    if (busy.current) return
    busy.current = true
    setPhase('running')
    setError(null)
    try {
      const source = await api.generate(prompt.trim(), length)
      setPrompt('')
      setPhase('idle')
      onMade(source)
    } catch (e) {
      setError(message(e))
      setPhase('idle')
    } finally {
      busy.current = false
    }
  }

  return (
    <form className="lib-make" onSubmit={e => { e.preventDefault(); if (ready && phase === 'idle') setPhase('confirm') }}>
      <label className="lib-field">
        <span>Describe the sound</span>
        <textarea
          rows={2}
          value={prompt}
          disabled={phase !== 'idle'}
          placeholder="A wooden door creaking open"
          onChange={e => setPrompt(e.target.value)}
          onKeyDown={e => e.stopPropagation()}
        />
      </label>
      <label className="lib-field lib-length">
        <span>Length (seconds)</span>
        <input
          type="text"
          inputMode="decimal"
          value={seconds}
          disabled={phase !== 'idle'}
          onChange={e => setSeconds(e.target.value)}
          onBlur={() => setSeconds(String(length))}
          onKeyDown={e => e.stopPropagation()}
        />
        <span className="dim">0.5 to 10</span>
      </label>
      {phase === 'idle' && <button type="submit" className="primary" disabled={!ready}>Make sound</button>}
      {phase === 'confirm' && (
        <div className="lib-confirm" role="group" aria-label="Confirm">
          <p>This costs ElevenLabs credits.</p>
          <div className="lib-actions">
            <button type="button" className="primary" onClick={run}>Make it</button>
            <button type="button" onClick={() => setPhase('idle')}>Cancel</button>
          </div>
        </div>
      )}
      {phase === 'running' && (
        <div role="status" className="lib-progress">
          <span>Making your sound...</span>
          <span className="lib-bar" aria-hidden="true"><span /></span>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  )
}
