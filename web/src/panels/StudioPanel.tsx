import { useEffect, useState } from 'react'

interface StyleRow { id: string; name: string; world: string; ready: boolean }
interface RefRow { id: string; kind: string; label: string }
const MAX = 12

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(path, init)
  const answer = await r.json().catch(() => null)
  if (!r.ok) throw new Error(typeof answer?.error === 'string' ? answer.error : `Something went wrong (${r.status}).`)
  return answer as T
}

/** Create, edit, or effects. Generate writes scripts and hands them over. It does not render. */
export function StudioPanel({ mode, onEdit, onMade }: { mode: 'create' | 'effects'; onEdit: () => void; onMade?: () => void }) {
  const [styles, setStyles] = useState<StyleRow[]>([])
  const [refs, setRefs] = useState<RefRow[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [style, setStyle] = useState('')
  const [story, setStory] = useState('')
  const [count, setCount] = useState(1)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [refKind, setRefKind] = useState('link')
  const [refLabel, setRefLabel] = useState('')
  const [refValue, setRefValue] = useState('')

  useEffect(() => {
    json<{ styles: StyleRow[]; references: RefRow[] }>('/api/batch/library').then(l => {
      const ready = l.styles.filter(s => s.ready)
      setStyles(ready)
      setRefs(l.references)
      setStyle(ready[0]?.id ?? '')
    }, (e: Error) => setError(e.message))
  }, [])

  const addRef = async () => {
    setError(null)
    try {
      await json('/api/batch/references', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: refKind, label: refLabel, value: refValue }),
      })
      const lib = await json<{ styles: StyleRow[]; references: RefRow[] }>('/api/batch/library')
      setRefs(lib.references)
      setRefKind('link')
      setRefLabel('')
      setRefValue('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const generate = async () => {
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      const stories = Array.from({ length: count }, () => story.trim())
      const made = await json<{ id: string }>('/api/batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'same-style', stories, styles: [style], references: picked }),
      })
      onMade?.()
      const started = await json<{ id: number }>(`/api/batch/${made.id}/write`, { method: 'POST' })
      let batch: { runs: { status: string; error: string }[] } | null = null
      for (;;) {
        const s = await json<{ state: string; error: string | null; result: { runs: { status: string; error: string }[] } | null }>(`/api/jobs/${started.id}`)
        if (s.state === 'failed') throw new Error(s.error ?? 'Writing failed.')
        if (s.state === 'done') { batch = s.result; onMade?.(); break }
        await new Promise(r => setTimeout(r, 1000))
      }
      const ready = batch?.runs.filter(r => r.status === 'handed-off').length ?? 0
      const failed = batch?.runs.find(r => r.error)
      setNote(ready > 0
        ? `${ready} script${ready === 1 ? '' : 's'} handed over to be built. Nothing has been rendered.`
        : (failed?.error ?? 'No script was written.'))
      setStory('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  if (mode === 'effects') {
    return (
      <section className="gen" aria-label="Effects">
        <p>Effects sit on the timeline of a video you already have: captions, a freeze frame, music, and the orange tools.</p>
        <button type="button" className="gen-go" onClick={onEdit}>Open a video</button>
      </section>
    )
  }

  const ok = story.trim() !== '' && style !== '' && !busy
  return (
    <section className="gen" aria-label="Create video">
      <p className="dim">A Minecraft short from a line, a style, and optional references. Generate writes the script and hands it over. It does not render.</p>
      {error && <p className="promptbar-error" role="alert">{error}</p>}
      {note && <p role="status">{note}</p>}
      <details className="gen-refs">
        <summary>Add a quick reference</summary>
        <select value={refKind} onChange={e => setRefKind(e.target.value)} aria-label="Reference type"><option value="link">Link</option><option value="note">Note</option></select>
        <input placeholder="Label" value={refLabel} onChange={e => setRefLabel(e.target.value)} />
        <input placeholder={refKind === 'link' ? 'https://...' : 'Text'} value={refValue} onChange={e => setRefValue(e.target.value)} />
        <button type="button" onClick={() => void addRef()}>Save</button>
      </details>
      <div className="ref-row">
        {picked.map(id => {
          const r = refs.find(x => x.id === id)
          return <button key={id} type="button" className="chip on" onClick={() => setPicked(picked.filter(x => x !== id))}>{r?.label ?? 'Reference'} ×</button>
        })}
        <select aria-label="Add a saved reference" value="" onChange={e => { if (e.target.value) setPicked([...picked, e.target.value]) }}>
          <option value="">Add references</option>
          {refs.filter(r => !picked.includes(r.id)).map(r => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>
      </div>
      <label className="gen-prompt">Prompt
        <textarea rows={3} value={story} aria-label="Story" placeholder="One line for the story" onChange={e => setStory(e.target.value)} />
      </label>
      <div className="style-chips" role="listbox" aria-label="Style">
        {styles.length === 0 && <span className="dim">Save a Minecraft style under Styles first.</span>}
        {styles.map(s => (
          <button key={s.id} type="button" className="chip" role="option" aria-selected={style === s.id} onClick={() => setStyle(s.id)}>{s.name}</button>
        ))}
      </div>
      <div className="promptbar-row">
        <label className="chip">Videos
          <select aria-label="Number of videos" value={count} onChange={e => setCount(Number(e.target.value))}>
            {Array.from({ length: MAX }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
        <span className="chip">Length follows the script</span>
      </div>
      <button type="button" className="gen-go" disabled={!ok} onClick={() => void generate()}>{busy ? 'Writing…' : 'Generate'}</button>
    </section>
  )
}
