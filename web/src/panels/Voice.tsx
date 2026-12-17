import { useCallback, useEffect, useState } from 'react'
import { api } from '../api.ts'
import { stamp } from '../clips.ts'
import type { Line, Lines, Take, Timeline } from '../types.ts'
import type { Task } from '../useTask.ts'
import { Ask } from './Ask.tsx'

const FASTEST = 1.25                  // studio/voice.py
const TOO_LONG = 1.4
const tidy = (s: string) => s.trim().split(/\s+/).join(' ')

export function Voice({ slug, timeline, task, onShow, onSpeak, onUse }: {
  slug: string
  timeline: Timeline
  task: Task
  onShow: (second: number) => void
  onSpeak: (lines: Line[], line: Line, text: string, onMade: () => void) => void
  onUse: (lines: Line[], line: Line, take: Take | null) => void
}) {
  const [got, setGot] = useState<Lines | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<number | null>(null)
  const load = useCallback(() => {
    setError(null)
    api.lines(slug).then(setGot, (x: Error) => setError(x.message))
  }, [slug])
  useEffect(load, [load])

  return (
    <section className="side" aria-label="Voice lines">
      <h2>Voice lines</h2>
      {error && <p className="error" role="alert">{error} <button type="button" onClick={load}>Try again</button></p>}
      {!got && !error && <p className="dim">Loading the lines.</p>}
      {got?.why && <p className="dim">{got.why}</p>}
      {got && !got.why && <p className="dim">Pick a line and write what should be said. The same voice says it, and only that line changes.</p>}
      {got && (
        <ol className="side-list">
          {got.lines.map(l => {
            const take = timeline.takes.find(t => t.line === l.line) ?? null
            return (
              <li key={l.line}>
                <button type="button" className="side-row" aria-expanded={open === l.line} onClick={() => { setOpen(open === l.line ? null : l.line); onShow(l.s) }}>
                  <span className="num dim">{stamp(timeline, l.s)}</span><span className="side-text side-wrap">{take?.text ?? l.text}</span>{take && <span className="side-good side-small">new</span>}
                </button>
                {open === l.line && (
                  <Edit line={l} take={take} canSpeak={got.why === null} captionsOn={timeline.captions !== null} task={task}
                    onSpeak={text => onSpeak(got.lines, l, text, load)} onUse={x => onUse(got.lines, l, x)} />
                )}
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

function Edit({ line, take, canSpeak, captionsOn, task, onSpeak, onUse }: {
  line: Line; take: Take | null; canSpeak: boolean; captionsOn: boolean; task: Task; onSpeak: (text: string) => void; onUse: (t: Take | null) => void
}) {
  const [draft, setDraft] = useState(take?.text ?? line.text)
  const text = tidy(draft)
  const seconds = ((line.e - line.s) * text.length) / Math.max(1, line.text.length)
  const tight = seconds / line.room
  return (
    <div className="side-edit">
      {canSpeak && (
        <>
          <label className="lib-field"><span>New words</span><textarea rows={3} maxLength={600} value={draft} onChange={e => setDraft(e.target.value)} /></label>
          <p className={`side-small ${tight > TOO_LONG ? 'error' : 'dim'}`}>
            About {seconds.toFixed(1)} s, room for {line.room.toFixed(1)} s.
            {tight > TOO_LONG ? ' Too long. Use fewer words.' : tight > FASTEST ? ' It will be sped up and may still run into the next line.' : tight > 1 ? ' It will be sped up a little.' : ''}
          </p>
          <Ask task={task} id={`line ${line.line}`} label="Record this line" yes="Record it" doing="Recording the line" disabled={!text || tight > TOO_LONG} onYes={() => onSpeak(text)}
            cost={<>This costs about {text.length} ElevenLabs credits, each time you press it.</>} />
        </>
      )}
      {(line.takes.length > 0 || take) && (
        <div className="side-edit" role="group" aria-label="Recordings of this line">
          <h3>Recordings</h3>
          <div><button type="button" aria-pressed={take === null} onClick={() => onUse(null)}>Original</button></div>
          {line.takes.map(({ take: t, over }) => (
            <div key={t.file}>
              <button type="button" className="side-take" aria-pressed={take?.file === t.file} onClick={() => onUse(t)}>{t.text}</button>
              {over > 0.02 && <p className="side-small side-warn">Runs {over.toFixed(1)} s into the next line.</p>}
            </div>
          ))}
          <p className="dim side-small">Switching between recordings is free.</p>
        </div>
      )}
      {take && !captionsOn && tidy(take.text).toLowerCase() !== tidy(line.text).toLowerCase() && (
        <p className="side-small side-warn">The picture still shows the old words. Make captions editable in the Captions tab to change them.</p>
      )}
    </div>
  )
}
