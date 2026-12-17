import { useRef, useState } from 'react'
import { api } from '../api.ts'
import type { Channel } from '../api.ts'
import './panels.css'

/** Sends the newest export to YouTube as a private draft. It never offers a public post. */
export function YoutubeDraft({ slug, title }: { slug: string; title: string }) {
  const box = useRef<HTMLDialogElement>(null)
  const [channels, setChannels] = useState<Channel[]>([])
  const [account, setAccount] = useState('channel-1')
  const [name, setName] = useState(title)
  const [preview, setPreview] = useState<{ file: string; kind: string; warning: string | null; signedIn: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const open = () => {
    setError(null)
    setLink(null)
    setName(title)
    api.channels().then(rows => {
      setChannels(rows)
      const id = rows.find(r => r.signedIn)?.id ?? rows[0]?.id ?? 'channel-1'
      setAccount(id)
      return api.youtubePreview(slug, id, title).then(setPreview, (e: Error) => setError(e.message))
    }, (e: Error) => setError(e.message))
    box.current?.showModal()
  }

  const changeAccount = (id: string) => {
    setAccount(id)
    api.youtubePreview(slug, id, name).then(setPreview, (e: Error) => setError(e.message))
  }

  const send = () => {
    setBusy(true)
    setError(null)
    api.youtube(slug, account, name, () => {}).then(
      result => { setLink(result.link); setPreview(p => p && { ...p, warning: result.warning }) },
      (e: Error) => setError(e.message),
    ).finally(() => setBusy(false))
  }

  return (
    <>
      <button type="button" onClick={open}>YouTube draft</button>
      <dialog ref={box} className="ed-help" aria-label="Private YouTube draft" onClick={x => { if (x.target === x.currentTarget) x.currentTarget.close() }}>
        <form method="dialog" className="channel">
          <h2>Private YouTube draft</h2>
          <p className="dim">This stays private. Nothing is posted for other people to see.</p>
          <label>Channel
            <select value={account} onChange={e => changeAccount(e.target.value)}>
              {channels.map(c => <option key={c.id} value={c.id}>{c.name}{c.signedIn ? '' : ' (not signed in)'}</option>)}
            </select>
          </label>
          <label>Title<input value={name} maxLength={100} onChange={e => setName(e.target.value)} /></label>
          {preview && <p className="dim">Video file: {preview.file}{preview.kind === 'original' ? ' (the finished video, because nothing has been exported yet)' : ''}</p>}
          {preview?.warning && <p role="alert" className="error">{preview.warning}</p>}
          {error && <p role="alert" className="error">{error}</p>}
          {link && <p>Draft is up. <a href={link}>Open it on YouTube</a></p>}
          <div className="ed-row">
            <button type="button" className="primary" disabled={busy || !preview?.signedIn || !name.trim()} onClick={send}>Upload private draft</button>
            <button type="submit" className="quiet">Close</button>
          </div>
        </form>
      </dialog>
    </>
  )
}