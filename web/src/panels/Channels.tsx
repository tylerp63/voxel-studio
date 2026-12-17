import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import type { Channel } from '../api.ts'

/** The two starter channels. Names and notes can change. A YouTube upload stays private. */
export function Channels() {
  const [rows, setRows] = useState<Channel[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = () => {
    api.channels().then(setRows, (e: Error) => setError(e.message))
  }
  useEffect(load, [])

  if (error) return <p className="pick-state error" role="alert">{error}</p>
  if (!rows) return <p className="pick-state dim">Loading channels...</p>

  return (
    <section className="channels" aria-label="Channels">
      <h2>Channels</h2>
      <p className="dim">Two starters. Change the name, the topic, the voice and the look whenever you like. YouTube drafts stay private.</p>
      <div className="channel-grid">
        {rows.map(row => <Card key={row.id} row={row} onChange={next => setRows(rows.map(x => x.id === next.id ? next : x))} onError={setError} />)}
      </div>
    </section>
  )
}

function Card({ row, onChange, onError }: { row: Channel; onChange: (c: Channel) => void; onError: (m: string) => void }) {
  const [draft, setDraft] = useState(row)
  const [hook, setHook] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const set = (patch: Partial<Channel>) => setDraft({ ...draft, ...patch })

  const save = () => {
    api.saveChannel(draft).then(saved => { onChange(saved); setDraft(saved); setNote('Saved') }, (e: Error) => onError(e.message))
  }
  const sign = (work: Promise<Channel | string>, waiting: string) => {
    setNote(waiting)
    work.then(() => api.channels().then(all => { const next = all.find(x => x.id === row.id); if (next) { onChange(next); setDraft(next) } setNote('Signed in') }), (e: Error) => { setNote(null); onError(e.message) })
  }

  return (
    <form className="channel" onSubmit={e => { e.preventDefault(); save() }}>
      <label>Name<input value={draft.name} maxLength={60} onChange={e => set({ name: e.target.value })} /></label>
      <label>Topic<input value={draft.topic} maxLength={120} onChange={e => set({ topic: e.target.value })} /></label>
      <label>Voice<input value={draft.voice} maxLength={160} onChange={e => set({ voice: e.target.value })} /></label>
      <label>Look<input value={draft.look} maxLength={160} onChange={e => set({ look: e.target.value })} /></label>
      <label>Opening lines already used
        <span className="ed-row">
          <input value={hook} maxLength={140} onChange={e => setHook(e.target.value)} placeholder="A line this channel should not repeat" />
          <button type="button" onClick={() => { const text = hook.trim(); if (!text || draft.hooks.includes(text)) return; set({ hooks: [...draft.hooks, text] }); setHook('') }}>Add</button>
        </span>
      </label>
      {draft.hooks.length > 0 && (
        <ul className="side-list">
          {draft.hooks.map(line => (
            <li key={line} className="side-line">
              <span className="side-text">{line}</span>
              <button type="button" onClick={() => set({ hooks: draft.hooks.filter(x => x !== line) })}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <p className="dim">{draft.signedIn ? 'YouTube is signed in for this channel.' : 'YouTube is not signed in for this channel.'}{note ? ` ${note}` : ''}</p>
      <div className="ed-row">
        <button type="submit">Save</button>
        {!draft.signedIn && draft.savedSignIn && <button type="button" onClick={() => sign(api.useSavedSignIn(row.id), 'Waiting for YouTube...')}>Use the saved sign-in</button>}
        {!draft.signedIn && <button type="button" disabled={!draft.canSignIn} onClick={() => sign(api.signIn(row.id, () => {}), 'Waiting for YouTube...')}>{draft.canSignIn ? 'Sign in' : 'Sign-in file missing'}</button>}
        {!draft.tiktokSignedIn && <button type="button" disabled={!draft.tiktokCanSignIn} onClick={() => sign(api.tiktokSignIn(row.id, () => {}), 'Waiting for TikTok...')}>{draft.tiktokCanSignIn ? 'Sign in to TikTok' : 'TikTok app missing'}</button>}
      </div>
    </form>
  )
}