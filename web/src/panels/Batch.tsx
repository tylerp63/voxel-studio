import { useCallback, useEffect, useState } from 'react'
import { runStatusWords } from './logic.ts'

interface Ref { id: string; kind: string; label: string; value: string }
interface Char { id: string; world: string; name: string }
interface Style { id: string; name: string; world: string; voice: string; captions: string; music: string; characters: string[]; ready: boolean }
interface Run { id: string; story: string; style: string; script: string; status: string; error: string; slug: string | null }
interface Batch { id: string; mode: string; runs: Run[]; estimate: { videos: number; credits: number; note: string } }
interface Library { references: Ref[]; styles: Style[]; characters: Char[]; writerReady: boolean; maxVideos: number }
interface Exports { exports: { slug: string; file: string; bytes: number }[]; folder: string }

async function call<T>(path: string, method = 'GET', body?: unknown, raw?: BodyInit): Promise<T> {
  const r = await fetch(path, { method, ...(raw ? { body: raw } : body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) })
  const answer = await r.json().catch(() => null)
  if (!r.ok) throw new Error(typeof answer?.error === 'string' ? answer.error : `Something went wrong (${r.status}).`)
  return answer as T
}

/** Stories and styles in, a grid of videos out. Scripts wait for your approval. Nothing renders here. */
export function Batch({ part = 'all' }: { part?: 'all' | 'grid' | 'styles' | 'characters' | 'downloads' }) {
  const [lib, setLib] = useState<Library | null>(null)
  const [batches, setBatches] = useState<Batch[]>([])
  const [dl, setDl] = useState<Exports | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = useCallback(() => {
    Promise.all([call<Library>('/api/batch/library'), call<Batch[]>('/api/batch'), call<Exports>('/api/downloads')])
      .then(([l, b, d]) => { setLib(l); setBatches(b); setDl(d) }, (e: Error) => setErr(e.message))
  }, [])
  useEffect(load, [load])
  const act = (work: Promise<unknown>, ok?: string) => work.then(() => { setErr(null); if (ok) setMsg(ok); load() }, (e: Error) => setErr(e.message))

  if (!lib) return <p className="pick-state dim">{err ?? 'Loading batch tools...'}</p>
  return (
    <section className="channels" aria-label="Batch">
      {part === 'grid' || part === 'all' ? <h2>Batch videos</h2> : null}
      {(part === 'grid' || part === 'all') && <p className="dim">Write stories, pick styles, then hand scripts over to be built. Only Minecraft styles can run for now.</p>}
      {err && <p className="pick-state error" role="alert">{err}</p>}
      {msg && <p className="dim" role="status">{msg}</p>}
      {!lib.writerReady && part === 'all' && <p className="dim">Gemini is not connected, so scripts cannot be written yet.</p>}
      {(part === 'all' || part === 'styles' || part === 'characters') && <Library lib={lib} act={act} part={part === 'all' ? 'both' : part} />}
      {(part === 'all' || part === 'grid') && <NewBatch lib={lib} act={act} />}
      {(part === 'all' || part === 'grid') && batches.map(b => <Grid key={b.id} b={b} lib={lib} act={act} exports={dl?.exports ?? []} />)}
      {(part === 'all' || part === 'downloads') && <Downloads dl={dl} act={act} />}
    </section>
  )
}

type Act = (work: Promise<unknown>, ok?: string) => void

function Library({ lib, act, part }: { lib: Library; act: Act; part: 'both' | 'styles' | 'characters' }) {
  const [ref, setRef] = useState({ kind: 'link', label: '', value: '' })
  const [st, setSt] = useState({ name: '', world: 'minecraft', voice: '', captions: '', music: '', characters: [] as string[] })
  const [cn, setCn] = useState({ name: '', world: 'minecraft' })
  const pick = (id: string) => setSt({ ...st, characters: st.characters.includes(id) ? st.characters.filter(x => x !== id) : [...st.characters, id] })
  return (
    <details className="batch-block" open>
      <summary>{part === 'styles' ? 'Styles' : part === 'characters' ? 'Characters' : 'Notes and links, characters and styles'}</summary>
      {part !== 'styles' && part !== 'characters' && <h3>Notes and links</h3>}
      {part === 'both' && <>
      <ul>{lib.references.map(r => <li key={r.id}>{r.kind}: {r.label} <button onClick={() => act(call(`/api/batch/references/${r.id}`, 'DELETE'))}>Remove</button></li>)}</ul>
      <select value={ref.kind} onChange={e => setRef({ ...ref, kind: e.target.value })}><option value="link">Link</option><option value="note">Note</option></select>
      <input placeholder="Label" value={ref.label} onChange={e => setRef({ ...ref, label: e.target.value })} />
      <input placeholder="Link or note" value={ref.value} onChange={e => setRef({ ...ref, value: e.target.value })} />
      <button onClick={() => act(call('/api/batch/references', 'POST', ref).then(() => setRef({ ...ref, label: '', value: '' })))}>Save note or link</button>
      </>}
      {(part === 'both' || part === 'characters') && <>
      <h3>Characters</h3>
      <p className="dim">A character is a 3D file, kept separate for Minecraft and Roblox.</p>
      {part === 'characters' && <p className="dim">Optional. Styles work without a character.</p>}
      <div className="avatar-grid">
        {lib.characters.map(c => (
          <article key={c.id} className="avatar-card">
            <div className="avatar-face" aria-hidden="true">{c.name.slice(0, 1).toUpperCase()}</div>
            <strong>{c.name}</strong>
            <span className="dim">{c.world}</span>
            <button type="button" className="quiet" onClick={() => act(call(`/api/batch/characters/${c.id}`, 'DELETE'))}>Remove</button>
          </article>
        ))}
      </div>
      <details>
        <summary>Add your own 3D file</summary>
        <form className="avatar-card avatar-new" onSubmit={e => e.preventDefault()}>
          <strong>Add a character</strong>
          <input placeholder="Name" aria-label="Character name" value={cn.name} onChange={e => setCn({ ...cn, name: e.target.value })} />
          <select aria-label="World" value={cn.world} onChange={e => setCn({ ...cn, world: e.target.value })}><option value="minecraft">Minecraft</option><option value="roblox">Roblox</option></select>
          <input type="file" accept=".glb,.gltf,.fbx,.obj,.png" aria-label="Character file" onChange={e => {
            const f = e.target.files?.[0]
            if (f) act(call(`/api/batch/characters?world=${cn.world}&name=${encodeURIComponent(cn.name || f.name)}&filename=${encodeURIComponent(f.name)}`, 'POST', undefined, f), 'Character saved')
            e.target.value = ''
          }} />
        </form>
      </details>
      </>}
      {(part === 'both' || part === 'styles') && <>
      <h3>Styles</h3>
      <ul>{lib.styles.map(s => <li key={s.id}>{s.name} ({s.world}{s.ready ? '' : ', renderer not built'}) <button onClick={() => act(call(`/api/batch/styles/${s.id}`, 'DELETE'))}>Remove</button></li>)}</ul>
      <input placeholder="Style name" value={st.name} onChange={e => setSt({ ...st, name: e.target.value })} />
      <select value={st.world} onChange={e => setSt({ ...st, world: e.target.value, characters: [] })}><option value="minecraft">Minecraft</option><option value="roblox">Roblox</option></select>
      <input placeholder="Voice" value={st.voice} onChange={e => setSt({ ...st, voice: e.target.value })} />
      <input placeholder="Captions" value={st.captions} onChange={e => setSt({ ...st, captions: e.target.value })} />
      <input placeholder="Music" value={st.music} onChange={e => setSt({ ...st, music: e.target.value })} />
      {lib.characters.filter(c => c.world === st.world).map(c => <label key={c.id}><input type="checkbox" checked={st.characters.includes(c.id)} onChange={() => pick(c.id)} /> {c.name}</label>)}
      <button onClick={() => act(call('/api/batch/styles', 'PUT', st).then(() => setSt({ ...st, name: '' })), 'Style saved')}>Save style</button>
      </>}
    </details>
  )
}

function NewBatch({ lib, act }: { lib: Library; act: Act }) {
  const [mode, setMode] = useState('same-style')
  const [stories, setStories] = useState('')
  const [styles, setStyles] = useState<string[]>([])
  const [refs, setRefs] = useState<string[]>([])
  const flip = (list: string[], id: string) => list.includes(id) ? list.filter(x => x !== id) : [...list, id]
  const single = mode === 'same-style'
  return (
    <details className="batch-block" open>
      <summary>New batch</summary>
      <label><input type="radio" checked={single} onChange={() => { setMode('same-style'); setStyles(styles.slice(0, 1)) }} /> Same style, different stories</label>
      <label><input type="radio" checked={!single} onChange={() => setMode('same-story')} /> Same story, different styles</label>
      <textarea rows={4} placeholder={single ? 'One story per line (up to 12)' : 'One story'} value={stories} onChange={e => setStories(e.target.value)} />
      <div>{lib.styles.map(s => <label key={s.id}><input type={single ? 'radio' : 'checkbox'} checked={styles.includes(s.id)} onChange={() => setStyles(single ? [s.id] : flip(styles, s.id))} /> {s.name}</label>)}</div>
      <div>{lib.references.map(r => <label key={r.id}><input type="checkbox" checked={refs.includes(r.id)} onChange={() => setRefs(flip(refs, r.id))} /> {r.label}</label>)}</div>
      <button onClick={() => act(call('/api/batch', 'POST', { mode, stories: stories.split('\n').filter(x => x.trim()), styles, references: refs }).then(() => setStories('')), 'Batch made. Write the scripts next.')}>Make batch</button>
    </details>
  )
}

function Grid({ b, lib, act, exports }: { b: Batch; lib: Library; act: Act; exports: { slug: string; file: string; bytes: number }[] }) {
  const name = (id: string) => lib.styles.find(s => s.id === id)?.name ?? id
  const [busy, setBusy] = useState(false)
  const write = () => {
    setBusy(true)
    act(call<{ id: number }>(`/api/batch/${b.id}/write`, 'POST').then(async j => {
      for (;;) {
        const s = await call<{ state: string; error: string | null }>(`/api/jobs/${j.id}`)
        if (s.state === 'done') return
        if (s.state === 'failed') throw new Error(s.error ?? 'Writing failed.')
        await new Promise(r => setTimeout(r, 1000))
      }
    }).finally(() => setBusy(false)))
  }
  return (
    <details className="batch-block" open>
      <summary>{b.id}: {b.estimate.videos} video{b.estimate.videos === 1 ? '' : 's'}, about {b.estimate.credits} voice credits</summary>
      <p className="dim">{b.estimate.note}</p>
      <button disabled={busy} onClick={write}>{busy ? 'Writing...' : 'Write missing scripts with Gemini'}</button>
      <button onClick={() => act(call(`/api/batch/${b.id}`, 'DELETE'))}>Delete batch</button>
      <div className="channel-grid">{b.runs.map(r => <RunCard key={r.id} b={b} r={r} style={name(r.style)} act={act} hasExport={exports.some(e => e.slug === r.slug)} />)}</div>
    </details>
  )
}

function RunCard({ b, r, style, act, hasExport }: { b: Batch; r: Run; style: string; act: Act; hasExport?: boolean }) {
  const [text, setText] = useState(r.script)
  useEffect(() => setText(r.script), [r.script])
  const locked = r.status === 'handed-off' || r.status === 'done'
  const base = `/api/batch/${b.id}/runs/${r.id}`
  const [busy, setBusy] = useState(false)
  const writeAgain = () => {
    setBusy(true)
    act(call(`${base}/redo`, 'POST').finally(() => setBusy(false)), 'Script written again')
  }
  return (
    <div className="channel-card">
      <strong>{r.story}</strong>
      <div className="dim">{style} · {runStatusWords(r.status)}</div>
      {r.error && <p className="pick-state error">{r.error}</p>}
      <textarea rows={8} disabled={locked} value={text} placeholder="B01 | First spoken line" onChange={e => setText(e.target.value)} />
      {!locked && <button onClick={() => act(call(`${base}/script`, 'PUT', { script: text }), 'Script saved')}>Save script</button>}
      {r.status === 'handed-off' && !r.slug && <button type="button" disabled={busy} onClick={writeAgain}>{busy ? 'Writing...' : 'Write again'}</button>}
      {locked && !r.slug && <p className="dim">Once the video exists, open the advanced section below to link it.</p>}
      {locked && <LinkProject base={base} slug={r.slug} act={act} />}
      {locked && r.slug && hasExport && <button onClick={() => act(call<{ folder: string; files: string[] }>('/api/downloads/save', 'POST', { slugs: [r.slug], zip: false }).then(r => {r}), 'Downloaded')}>Download</button>}
    </div>
  )
}

function LinkProject({ base, slug, act }: { base: string; slug: string | null; act: Act }) {
  const [v, setV] = useState(slug ?? '')
  return (
    <details>
      <summary>Advanced: link a finished video</summary>
      <div><input placeholder="Project name" value={v} onChange={e => setV(e.target.value)} /><button onClick={() => act(call(`${base}/link`, 'POST', { slug: v }), 'Linked')}>Link finished video</button></div>
    </details>
  )
}

function Downloads({ dl, act }: { dl: Exports | null; act: Act }) {
  const [sel, setSel] = useState<string[]>([])
  const [saved, setSaved] = useState<string | null>(null)
  if (!dl) return null
  const save = (zip: boolean) => act(call<{ folder: string; files: string[] }>('/api/downloads/save', 'POST', { slugs: sel, zip }).then(r => setSaved(`${r.files.length} file${r.files.length === 1 ? '' : 's'} saved in ${r.folder}`)))
  return (
    <details className="batch-block" open>
      <summary>Downloads to this PC</summary>
      <p className="dim">Saved to {dl.folder}</p>
      {dl.exports.length === 0 && <p className="dim">No exported videos yet. Export a short first.</p>}
      {dl.exports.map(e => <label key={e.slug}><input type="checkbox" checked={sel.includes(e.slug)} onChange={() => setSel(sel.includes(e.slug) ? sel.filter(x => x !== e.slug) : [...sel, e.slug])} /> {e.slug} ({(e.bytes / 1e6).toFixed(1)} MB)</label>)}
      <button disabled={!sel.length} onClick={() => save(false)}>Save videos</button>
      <button disabled={!sel.length} onClick={() => save(true)}>Save as one zip</button>
      <button onClick={() => act(call('/api/downloads/show', 'POST'))}>Open folder</button>
      {saved && <p role="status">{saved}</p>}
    </details>
  )
}
