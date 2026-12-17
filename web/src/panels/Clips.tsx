import { HOLD_MAX, lengthOf, stamp, trackOf, untouched } from '../clips.ts'
import { clock } from '../edit.ts'
import { EFFECTS_MAX, pauses } from '../pacing.ts'
import type { Range } from '../pacing.ts'
import type { Clip, Effect, Timeline, Word } from '../types.ts'
import { Field } from './Inspector.tsx'

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3]
const ZOOMS = [0.1, 0.2, 0.35]
const SHAKES: [string, number][] = [['Light', 0.008], ['Medium', 0.015], ['Strong', 0.03]]
const LONG = 0.6
const FADE_MAX = 5

export const effectName = (x: Pick<Effect, 'kind' | 'amount'>) => (x.kind === 'zoom' ? `Zoom ${Math.round(x.amount * 100)}%` : 'Shake')

export interface ClipActions {
  patch: (p: Partial<Clip>, key: string) => void
  rate: (rate: number) => void
  copy: () => void
  paste: () => void
  duplicate: () => void
  remove: () => void
  rangeEdge: (side: 'start' | 'end') => void
  cutRange: () => void
  speedRange: (rate: number) => void
  effect: (kind: Effect['kind'], amount: number) => void
  trimPause: (gap: { at: number; len: number }) => void
  removeEffect: (id: string) => void
}

export function Clips({ timeline, words, chosen, range, canPaste, actions, onShow }: {
  timeline: Timeline
  words: Word[]
  chosen: Clip[]
  /** The part that the buttons work on, in frames of the finished video. */
  range: Range
  canPaste: boolean
  actions: ClipActions
  onShow: (second: number) => void
}) {
  const { fps } = timeline
  const track = trackOf(timeline)
  const full = timeline.effects.length >= EFFECTS_MAX
  const gaps = pauses(timeline, words, LONG)
  const empty = range.end <= range.start
  return (
    <section className="side" aria-label="Clips">
      <h2>Clips</h2>
      <p>Finished length <span className="num">{clock(track.seconds)}</span>{!untouched(timeline) && <span className="dim num"> (was {clock(timeline.frames / fps)})</span>}</p>
      {chosen.length > 0 ? <Chosen chosen={chosen} fps={fps} canPaste={canPaste} actions={actions} /> : (
        <>
          <p className="dim">Click a clip in the timeline to change it. Press Ctrl+K to split at the playhead. Drag a clip to move it, or its edge to make it shorter or longer.</p>
          {canPaste && <div><button type="button" onClick={actions.paste}>Paste at playhead</button></div>}
        </>
      )}

      <h3>Long pauses</h3>
      {gaps.length === 0 ? <p className="dim">No pause between words is longer than {LONG} seconds.</p> : (
        <ul className="side-list">
          {gaps.map(g => (
            <li key={g.at} className="side-line">
              <button type="button" className="side-row" onClick={() => onShow(g.at)}><span className="num dim">{clock(g.at)}</span><span className="side-text">{g.len.toFixed(1)} s quiet</span></button>
              <button type="button" onClick={() => actions.trimPause(g)}>Trim</button>
            </li>
          ))}
        </ul>
      )}

      <h3>Change a part</h3>
      <p className="num">{clock(range.start / fps)} to {clock(range.end / fps)} <span className="dim">({((range.end - range.start) / fps).toFixed(2)} s)</span></p>
      <div className="ed-row">
        <button type="button" onClick={() => actions.rangeEdge('start')}>Start at playhead</button>
        <button type="button" onClick={() => actions.rangeEdge('end')}>End at playhead</button>
      </div>
      <div className="side-choice"><span>Time</span>
        <div className="ed-row">
          <button type="button" className="danger" disabled={empty} onClick={actions.cutRange}>Cut it out</button>
          {SPEEDS.map(r => <button type="button" key={r} disabled={empty} onClick={() => actions.speedRange(r)}>{r}x</button>)}
        </div>
      </div>
      <div className="side-choice"><span>Zoom in</span>
        <div className="ed-row">{ZOOMS.map(a => <button type="button" key={a} disabled={empty || full} onClick={() => actions.effect('zoom', a)}>{Math.round(a * 100)}%</button>)}</div>
      </div>
      <div className="side-choice"><span>Shake</span>
        <div className="ed-row">{SHAKES.map(([n, a]) => <button type="button" key={n} disabled={empty || full} onClick={() => actions.effect('shake', a)}>{n}</button>)}</div>
      </div>
      {full && <p className="dim side-small">A video can have {EFFECTS_MAX} zooms and shakes. Remove one to add another.</p>}

      {timeline.effects.length > 0 && <h3>Zooms and shakes</h3>}
      <ul className="side-list">
        {timeline.effects.map(x => {
          const at = stamp(timeline, x.start / fps)
          return (
            <li key={x.id} className="side-line">
              <button type="button" className="side-row" onClick={() => onShow(track.near(x.start / fps))}><span className="num dim">{at}</span><span className="side-text">{effectName(x)}, {((x.end - x.start) / fps).toFixed(1)} s</span></button>
              <button type="button" aria-label={`Remove ${effectName(x)} at ${at}`} onClick={() => actions.removeEffect(x.id)}>Remove</button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function Chosen({ chosen, fps, canPaste, actions }: { chosen: Clip[]; fps: number; canPaste: boolean; actions: ClipActions }) {
  const [first] = chosen
  const moving = chosen.filter(c => !c.hold)
  const seconds = chosen.reduce((n, c) => n + lengthOf(c), 0) / fps
  return (
    <div className="side-edit" role="group" aria-label="Selected clips">
      <h3>{chosen.length > 1 ? `${chosen.length} clips` : first.hold ? 'Freeze frame' : 'This clip'}, <span className="num">{seconds.toFixed(2)} s</span></h3>
      {moving.length > 0 ? (
        <div className="side-choice"><span>Speed</span>
          <div className="ed-row">{SPEEDS.map(r => <button type="button" key={r} aria-pressed={moving.every(c => c.rate === r)} onClick={() => actions.rate(r)}>{r}x</button>)}</div>
        </div>
      ) : (
        <Field id="clip-hold" label="Length" unit="s" value={first.hold / fps} min={1 / fps} max={HOLD_MAX / fps} slider={[0.1, 5]} step={0.1} decimals={2}
          onSet={v => actions.patch({ hold: Math.max(1, Math.min(HOLD_MAX, Math.round(v * fps))) }, 'hold')} />
      )}
      <Field id="clip-in" label="Fade in" unit="s" value={first.fadeIn} min={0} max={FADE_MAX} slider={[0, 2]} step={0.05} decimals={2} onSet={fadeIn => actions.patch({ fadeIn }, 'fadeIn')} />
      <Field id="clip-out" label="Fade out" unit="s" value={first.fadeOut} min={0} max={FADE_MAX} slider={[0, 2]} step={0.05} decimals={2} onSet={fadeOut => actions.patch({ fadeOut }, 'fadeOut')} />
      <div className="ed-row">
        <button type="button" onClick={actions.copy}>Copy</button>
        <button type="button" disabled={!canPaste} onClick={actions.paste}>Paste</button>
        <button type="button" onClick={actions.duplicate}>Duplicate</button>
        <button type="button" className="danger" onClick={actions.remove}>Delete</button>
      </div>
    </div>
  )
}
