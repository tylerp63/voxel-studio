import { useRef, useState } from 'react'
import { api } from '../api.ts'
import type { Channel } from '../api.ts'
import './panels.css'

/** Sends the newest export to the TikTok inbox. It never posts the video. */
export function TiktokDraft({ slug, title }: { slug: string; title: string }) {
  const box = useRef<HTMLDialogElement>(null)
  const [channels, setChannels] = useState<Channel[]>([])
  const [account, setAccount] = useState('channel-1')
  const [name, setName] = useState(title)
  const [preview, setPreview] = useState<{ file: string; kind: string; warning: string | null; signedIn: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const open = () => {
    setError(null)
    setNote(null)
    setName(title)
    api.channels().then(rows => {
      setChannels(rows)
      const id = rows.find(r => r.tiktokSignedIn)?.id ?? rows[0]?.id ?? 'channel-1'
      setAccount(id)
      return api.tiktokPreview(slug, id, title).then(setPreview, (e: Error) => setError(e.message))
    }, (e: Error) => setError(e.message))
    box.current?.showModal()
  }

  const changeAccount = (id: string) => {
    setAccount(id)
    api.tiktokPreview(slug, id, name).then(setPreview, (e: Error) => setError(e.message))
  }

  const send = () => {
    setBusy(true)
    setError(null)
    api.tiktok(slug, account, name, () => {}).then(
      result => { setNote(result.note); setPreview(p => p && { ...p, warning: result.warning }) },
      (e: Error) => setError(e.message),
    ).finally(() => setBusy(false))
  }

  return (
    <>
      <button type="button" onClick={open}>TikTok draft</button>
      <dialog ref={box} className="ed-help" aria-label="TikTok inbox draft" onClick={x => { if (x.target === x.currentTarget) x.currentTarget.close() }}>
        <form method="dialog" className="channel">
          <h2>TikTok inbox draft</h2>
          <p className="dim">This goes to your TikTok inbox. You finish it in the TikTok app. It is not posted for other people.</p>
          <label>Channel
            <select value={account} onChange={e => changeAccount(e.target.value)}>
              {channels.map(c => <option key={c.id} value={c.id}>{c.name}{c.tiktokSignedIn ? '' : ' (not signed in)'}</option>)}
            </select>
          </label>
          <label>Title<input value={name} maxLength={100} onChange={e => setName(e.target.value)} /></label>
          <p className="dim">The title is remembered here so you do not repeat it. TikTok asks you for the caption when you finish the draft.</p>
          {preview && <p className="dim">Video file: {preview.file}{preview.kind === 'original' ? ' (the finished video, because nothing has been exported yet)' : ''}</p>}
          {preview?.warning && <p role="alert" className="error">{preview.warning}</p>}
          {error && <p role="alert" className="error">{error}</p>}
          {note && <p role="status">{note}</p>}
          <div className="ed-row">
            <button type="button" className="primary" disabled={busy || !preview?.signedIn || !name.trim()} onClick={send}>Send inbox draft</button>
            <button type="submit" className="quiet">Close</button>
          </div>
        </form>
      </dialog>
    </>
  )
}
