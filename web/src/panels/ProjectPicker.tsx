import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import type { ProjectSummary } from '../types.ts'
import { formatLength } from './logic.ts'
import './panels.css'

type Load = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; projects: ProjectSummary[] }
type Exports = { slug: string }[] | null

export function ProjectPicker({ onOpen, opening }: { onOpen: (slug: string) => void; opening: string | null }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' })
  const [exports, setExports] = useState<Exports>(null)

  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let live = true
    fetch('/api/downloads').then(
      r => r.json().then(data => { if (live && Array.isArray(data.exports)) setExports(data.exports) }),
      () => {}
    )
    return () => { live = false }
  }, [])

  useEffect(() => {
    let live = true
    api.projects().then(
      projects => { if (live) setLoad({ status: 'ready', projects }) },
      (e: unknown) => { if (live) setLoad({ status: 'error', message: e instanceof Error ? e.message : 'Something went wrong.' }) },
    )
    return () => { live = false }
  }, [attempt])

  const fetchProjects = () => { setLoad({ status: 'loading' }); setAttempt(n => n + 1) }

  if (load.status === 'loading') return <p className="pick-state dim" role="status">Loading your shorts...</p>
  if (load.status === 'error') {
    return (
      <div className="pick-state" role="alert">
        <p className="error">{load.message}</p>
        <button type="button" onClick={fetchProjects}>Retry</button>
      </div>
    )
  }
  if (load.projects.length === 0) return <p className="pick-state dim">No shorts found yet.</p>

  return (
    <ul className="pick-grid" aria-label="Your shorts">
      {load.projects.map(p => <Card key={p.slug} project={p} opening={opening} onOpen={onOpen} exports={exports} />)}
    </ul>
  )
}

function Download({ slug }: { slug: string }) {
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    setSaved(false)
    setError(null)
    try {
      const r = await fetch('/api/downloads/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slugs: [slug] }) })
      const answer = await r.json().catch(() => null)
      if (!r.ok) throw new Error(typeof answer?.error === 'string' ? answer.error : 'Could not save the file.')
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }
  return <button type="button" className="quiet" title={error ?? undefined} onClick={e => { e.stopPropagation(); void save() }}>{saved ? 'Saved' : 'Download'}</button>
}

function Card({ project: p, opening, onOpen, exports }: { project: ProjectSummary; opening: string | null; onOpen: (slug: string) => void; exports: Exports }) {
  const [posterFailed, setPosterFailed] = useState(false)
  const isOpening = opening === p.slug
  const disabled = !p.hasVideo || (opening !== null && !isOpening)
  const hasExport = exports !== null && exports.some(e => e.slug === p.slug)

  return (
    <li>
      <div className="pick-card">
        <button
          type="button"
          className="pick-open"
          disabled={disabled}
          aria-busy={isOpening}
          onClick={() => { if (!isOpening) onOpen(p.slug) }}
        >
        <span className="pick-poster">
          {p.hasVideo && !posterFailed
            ? <img src={api.posterUrl(p.slug)} alt="" loading="lazy" onError={() => setPosterFailed(true)} />
            : null}
          {isOpening && (
            <span className="pick-opening" role="status">
              <span>Opening...</span>
              <span className="lib-bar" aria-hidden="true"><span /></span>
            </span>
          )}
        </span>
        <span className="pick-title">{p.title}</span>
        <span className="pick-length num dim">{p.seconds === null ? 'Length unknown' : formatLength(p.seconds)}</span>
        </button>
        {p.hasVideo && hasExport && <Download slug={p.slug} />}
        {!p.hasVideo && <span className="pick-note">No finished video yet</span>}
        {p.hasVideo && !p.editable && <span className="pick-note dim">Old sound stays as one track; you can add new sounds on top</span>}
        {p.hasVideo && !p.opened && <span className="pick-note dim">First open can take half a minute</span>}
      </div>
    </li>
  )
}
