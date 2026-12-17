import { useEffect, useState } from 'react'
import { api } from '../api.ts'
import type { Channel, Idea, QueueJob } from '../api.ts'

/** Ideas and the week they are planned for. Nothing here starts a render. */
export function Plan() {
  return (
    <>
      <Ideas />
      <Queue />
    </>
  )
}

function weekDays() {
  const today = new Date()
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7))
  return Array.from({ length: 7 }, (_, i) => {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
    const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
    const label = day.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
    return { iso, label, today: iso === localIso(today) }
  })
}

function localIso(day: Date) {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
}

function Ideas() {
  const [rows, setRows] = useState<Idea[] | null>(null)
  const [channels, setChannels] = useState<Channel[]>([])
  const [line, setLine] = useState('')
  const [channel, setChannel] = useState('channel-1')
  const [error, setError] = useState<string | null>(null)
  const days = weekDays()

  const load = () => {
    api.ideas().then(setRows, (e: Error) => setError(e.message))
    api.channels().then(setChannels, () => {})
  }
  useEffect(load, [])

  const add = () => {
    const text = line.trim()
    if (!text) return
    api.addIdea(text, channel).then(made => { setRows(list => [made, ...(list ?? [])]); setLine('') }, (e: Error) => setError(e.message))
  }
  const change = (next: Idea) => {
    api.saveIdea(next).then(saved => setRows(list => (list ?? []).map(x => x.id === saved.id ? saved : x)), (e: Error) => setError(e.message))
  }
  const remove = (id: string) => {
    api.removeIdea(id).then(() => setRows(list => (list ?? []).filter(x => x.id !== id)), (e: Error) => setError(e.message))
  }

  if (!rows && error) return <p className="pick-state error" role="alert">{error}</p>
  if (!rows) return <p className="pick-state dim">Loading ideas...</p>

  const name = (id: string) => channels.find(c => c.id === id)?.name ?? id

  return (
    <section className="plan" aria-label="Ideas">
      <h2>Ideas</h2>
      <p className="dim">Type one line and put it on a day. This only remembers the plan. It does not start a render.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <form className="ed-row" onSubmit={e => { e.preventDefault(); add() }}>
        <input value={line} maxLength={140} onChange={e => setLine(e.target.value)} placeholder="One line for a short" aria-label="New idea" />
        <select value={channel} onChange={e => setChannel(e.target.value)} aria-label="Channel for the new idea">
          {(channels.length ? channels : [{ id: 'channel-1', name: 'Channel 1' }, { id: 'channel-2', name: 'Channel 2' }]).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button type="submit">Add idea</button>
      </form>
      <div className="week">
        {days.map(day => (
          <div key={day.iso} className={day.today ? 'day today' : 'day'}>
            <h3>{day.label}</h3>
            {rows.filter(idea => idea.day === day.iso).map(idea => <Card key={idea.id} idea={idea} name={name(idea.channel)} days={days} onChange={change} onRemove={remove} />)}
          </div>
        ))}
      </div>
      <h3>Outside this week</h3>
      {rows.filter(idea => !days.some(day => day.iso === idea.day)).length === 0
        ? <p className="dim">Nothing else.</p>
        : <ul className="side-list">{rows.filter(idea => !days.some(day => day.iso === idea.day)).map(idea => (
          <li key={idea.id}><Card idea={idea} name={name(idea.channel)} days={days} onChange={change} onRemove={remove} /></li>
        ))}</ul>}
    </section>
  )
}

function Card({ idea, name, days, onChange, onRemove }: { idea: Idea; name: string; days: { iso: string; label: string }[]; onChange: (idea: Idea) => void; onRemove: (id: string) => void }) {
  return (
    <article className="idea">
      <p>{idea.line}</p>
      <p className="dim">{name}</p>
      {idea.warning && <p className="dim" role="status">{idea.warning}</p>}
      <label className="dim">Day
        <select value={idea.day && days.some(day => day.iso === idea.day) ? idea.day : ''} onChange={e => onChange({ ...idea, day: e.target.value || null })} aria-label={`Day for ${idea.line}`}>
          <option value="">Not scheduled</option>
          {days.map(day => <option key={day.iso} value={day.iso}>{day.label}</option>)}
          {idea.day && !days.some(day => day.iso === idea.day) && <option value={idea.day}>{idea.day}</option>}
        </select>
      </label>
      <button type="button" onClick={() => onRemove(idea.id)}>Remove</button>
    </article>
  )
}

const stateWord: Record<QueueJob['state'], string> = { waiting: 'Waiting', running: 'Running', done: 'Done', failed: 'Failed' }

function Queue() {
  const [rows, setRows] = useState<QueueJob[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    const load = () => { api.queue().then(next => { if (live) setRows(next) }, (e: Error) => { if (live) setError(e.message) }) }
    load()
    const timer = setInterval(load, 2000)
    return () => { live = false; clearInterval(timer) }
  }, [])

  if (error) return <p className="pick-state error" role="alert">{error}</p>
  const active = (rows ?? []).filter(row => row.state === 'waiting' || row.state === 'running')
  const recent = (rows ?? []).filter(row => row.state === 'done' || row.state === 'failed').slice(0, 5)

  return (
    <section className="plan" aria-label="Queue">
      <h2>Queue</h2>
      <p className="dim">Exports, shot renders, voice lines, YouTube drafts and TikTok inbox drafts wait here. Only one runs at a time, so they do not fight over the graphics card.</p>
      {!rows && <p className="dim">Loading the queue...</p>}
      {rows && active.length === 0 && recent.length === 0 && <p className="dim">Nothing is waiting.</p>}
      <ul className="side-list">
        {[...active, ...recent].map(row => (
          <li key={row.id} className="side-line">
            <span className="side-text">{row.name}</span>
            <span className="dim">{stateWord[row.state]}{row.note ? `. ${row.note}` : ''}{row.error ? `. ${row.error}` : ''}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
