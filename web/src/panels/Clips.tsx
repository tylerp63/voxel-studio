import { clock } from '../edit.ts'
import { EFFECTS_MAX, lengthAfter, pauses, refusePace } from '../pacing.ts'
import type { Range } from '../pacing.ts'
import type { Effect, Timeline, Word } from '../types.ts'

const SPEEDS = [0.75, 1.25, 1.5, 2]
const ZOOMS = [0.1, 0.2, 0.35]
const SHAKES: [string, number][] = [['Light', 0.008], ['Medium', 0.015], ['Strong', 0.03]]
const LONG = 0.6

export const paceName = (rate: number) => (rate === 0 ? 'Cut' : `Speed ${rate}x`)
export const effectName = (x: Pick<Effect, 'kind' | 'amount'>) => (x.kind === 'zoom' ? `Zoom ${Math.round(x.amount * 100)}%` : 'Shake')

export function Pacing({ timeline, words, range, onRange, playhead, onPace, onEffect, onTrim, onRemove, onShow }: {
  timeline: Timeline
  words: Word[]
  /** The part that the buttons work on, in timeline frames. */
  range: Range
  onRange: (r: Range) => void
  playhead: () => number
  onPace: (r: Range, rate: number) => void
  onEffect: (r: Range, kind: Effect['kind'], amount: number) => void
  onTrim: (gap: { at: number; len: number }) => void
  onRemove: (id: string) => void
  onShow: (second: number) => void
}) {
  const { frames } = timeline
  const fps = timeline.fps
  const second = Math.round(fps)
  const full = timeline.effects.length >= EFFECTS_MAX
  const gaps = pauses(timeline, words, LONG)
  const empty = range.end <= range.start
  const no = empty ? null : refusePace(timeline, range, 0)
  const blocked = empty ? null : refusePace(timeline, range, 1.25)
  const edits = [
    ...timeline.pace.map(p => ({ id: p.id, start: p.start, end: p.end, name: paceName(p.rate) })),
    ...timeline.effects.map(x => ({ id: x.id, start: x.start, end: x.end, name: effectName(x) })),
  ].sort((a, b) => a.start - b.start)
  const setStart = () => {
    const start = Math.min(frames - 1, playhead())
    onRange({ start, end: range.end > start ? range.end : Math.min(frames, start + second) })
  }
  const setEnd = () => {
    const end = Math.min(frames, Math.max(1, playhead()))
    onRange({ start: range.start < end ? range.start : Math.max(0, end - second), end })
  }
  return (
    <section className="side" aria-label="Pacing">
      <h2>Pacing</h2>
      <p>Finished length <span className="num">{clock(lengthAfter(timeline))}</span>{timeline.pace.length > 0 && <span className="dim num"> (was {clock(frames / fps)})</span>}</p>

      <h3>Long pauses</h3>
      {gaps.length === 0 ? <p className="dim">No pause between words is longer than {LONG} seconds.</p> : (
        <ul className="side-list">
          {gaps.map(g => (
            <li key={g.at} className="side-line">
              <button type="button" className="side-row" onClick={() => onShow(g.at)}><span className="num dim">{clock(g.at)}</span><span className="side-text">{g.len.toFixed(1)} s quiet</span></button>
              <button type="button" onClick={() => onTrim(g)}>Trim</button>
            </li>
          ))}
        </ul>
      )}

      <h3>Change a part</h3>
      <p className="num">{clock(range.start / fps)} to {clock(range.end / fps)} <span className="dim">({((range.end - range.start) / fps).toFixed(2)} s)</span></p>
      <div className="ed-row">
        <button type="button" onClick={setStart}>Start at playhead</button>
        <button type="button" onClick={setEnd}>End at playhead</button>
      </div>
      <div className="side-choice"><span>Time</span>
        <div className="ed-row">
          <button type="button" className="danger" disabled={empty || no !== null} onClick={() => onPace(range, 0)}>Cut it out</button>
          {SPEEDS.map(r => <button type="button" key={r} disabled={empty || blocked !== null} onClick={() => onPace(range, r)}>{r}x</button>)}
        </div>
      </div>
      {(blocked ?? no) && <p className="dim side-small">{blocked ?? no}</p>}
      <div className="side-choice"><span>Zoom in</span>
        <div className="ed-row">{ZOOMS.map(a => <button type="button" key={a} disabled={empty || full} onClick={() => onEffect(range, 'zoom', a)}>{Math.round(a * 100)}%</button>)}</div>
      </div>
      <div className="side-choice"><span>Shake</span>
        <div className="ed-row">{SHAKES.map(([n, a]) => <button type="button" key={n} disabled={empty || full} onClick={() => onEffect(range, 'shake', a)}>{n}</button>)}</div>
      </div>
      {full && <p className="dim side-small">A video can have {EFFECTS_MAX} zooms and shakes. Remove one to add another.</p>}
      <p className="dim side-small">Playing here skips the cuts, but keeps normal speed. Press Quick test to see and hear speed changes.</p>

      {edits.length > 0 && <h3>Your changes</h3>}
      <ul className="side-list">
        {edits.map(x => (
          <li key={x.id} className="side-line">
            <button type="button" className="side-row" onClick={() => onShow(x.start / fps)}><span className="num dim">{clock(x.start / fps)}</span><span className="side-text">{x.name}, {((x.end - x.start) / fps).toFixed(1)} s</span></button>
            <button type="button" aria-label={`Remove ${x.name} at ${clock(x.start / fps)}`} onClick={() => onRemove(x.id)}>Remove</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
