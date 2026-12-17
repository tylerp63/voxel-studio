import { CAPTION_MAX, captionText } from '../captions.ts'
import { stamp, untouched } from '../clips.ts'
import type { Caption, Timeline } from '../types.ts'
import type { Task } from '../useTask.ts'
import { Ask } from './Ask.tsx'
import { Field } from './Inspector.tsx'

export function Captions({ timeline, hasClean, task, open, onOpen, onMakeClean, onTurnOn, onTurnOff, onLook, onPatch, onSplit, onJoin, onRemove, onAdd }: {
  timeline: Timeline
  hasClean: boolean
  task: Task
  /** The caption whose settings are open. */
  open: string | null
  onOpen: (c: Caption | null) => void
  onMakeClean: () => void
  onTurnOn: () => void
  onTurnOff: () => void
  onLook: (p: { y?: number; size?: number }) => void
  onPatch: (id: string, p: Partial<Caption>) => void
  onSplit: (id: string, after: number) => void
  onJoin: (id: string) => void
  onRemove: (id: string) => void
  onAdd: () => void
}) {
  const c = timeline.captions
  const minutes = Math.max(1, Math.round((timeline.frames * 0.14) / 60))
  const makeClean = (
    <Ask task={task} id="clean" label="Make a caption-free copy" yes="Make it" doing="Rendering the video without captions" onYes={onMakeClean}
      cost={<>This renders the whole video again on your graphics card. It takes about {minutes} {minutes === 1 ? 'minute' : 'minutes'}, and games or VoxelCut should not run meanwhile. Your finished video stays as it is.</>} />
  )
  if (!c) {
    return (
      <section className="side" aria-label="Captions">
        <h2>Captions</h2>
        <p className="dim">The captions are part of the finished picture now. The Studio can draw its own ones that look the same and that you can change.</p>
        {hasClean ? (
          <>
            <div><button type="button" className="primary" disabled={task.running !== null} onClick={onTurnOn}>Make captions editable</button></div>
            {task.failed?.id === 'captions' && <p className="error" role="alert">{task.failed.message}</p>}
          </>
        ) : (
          <>
            <p className="dim">For that it needs a copy of this video without captions. You make it once.</p>
            {makeClean}
          </>
        )}
      </section>
    )
  }
  return (
    <section className="side" aria-label="Captions">
      <h2>Captions</h2>
      {!hasClean && (
        <>
          <p className="dim">The caption-free copy is missing, or the video was rendered again after it was made. Make a new one to see and export these captions.</p>
          {makeClean}
        </>
      )}
      <Field id="cap-size" label="Size" value={c.size} min={4} max={20} slider={[4, 20]} step={1} decimals={0} onSet={v => onLook({ size: Math.round(v) })} />
      <Field id="cap-y" label="Distance from the top" unit="px" value={c.y} min={0} max={1860} slider={[0, 1860]} step={5} decimals={0} onSet={v => onLook({ y: Math.round(v) })} />
      <p className="dim side-small">Long captions get smaller so they fit. Use Guide above the timeline to see what the apps cover.</p>
      <div className="ed-row">
        <button type="button" onClick={onAdd}>Add at playhead</button>
        <button type="button" className="quiet" onClick={onTurnOff} title="Goes back to the captions in the finished picture. You can undo it.">Use original captions</button>
      </div>
      <ol className="side-list">
        {c.items.map((x, i) => (
          <li key={x.id} data-caption={x.id}>
            <button type="button" className="side-row" aria-expanded={open === x.id} onClick={() => onOpen(open === x.id ? null : x)}>
              <span className="num dim">{stamp(timeline, x.s)}</span><span className="side-text">{x.text || '(empty)'}</span>
            </button>
            {open === x.id && <Edit c={x} where={untouched(timeline) ? '' : ' in the original'} next={c.items[i + 1]} onPatch={p => onPatch(x.id, p)} onSplit={n => onSplit(x.id, n)} onJoin={() => onJoin(x.id)} onRemove={() => onRemove(x.id)} />}
          </li>
        ))}
      </ol>
    </section>
  )
}

function Edit({ c, where, next, onPatch, onSplit, onJoin, onRemove }: {
  c: Caption; where: string; next: Caption | undefined; onPatch: (p: Partial<Caption>) => void; onSplit: (after: number) => void; onJoin: () => void; onRemove: () => void
}) {
  const words = c.text.split(' ')
  return (
    <div className="side-edit">
      <label className="lib-field"><span>Text</span>
        <input type="text" data-own-undo value={c.text} maxLength={CAPTION_MAX} onChange={e => onPatch({ text: captionText(e.target.value) })} /></label>
      <div className="cap-times">
        <Field id="cap-start" label={`Start${where}`} unit="s" value={c.s} min={0} max={3600} decimals={2} onSet={s => onPatch({ s })} />
        <Field id="cap-end" label={`End${where}`} unit="s" value={c.e} min={0} max={3600} decimals={2} onSet={e => onPatch({ e })} />
      </div>
      <p className="dim side-small">Click a word to colour it. Click the line between two words to split there.</p>
      <div className="cap-words">
        {words.map((w, i) => (
          <span key={i}>
            <button type="button" aria-pressed={c.hot.includes(i)} style={{ color: c.hot.includes(i) ? c.hotColor : c.color }}
              onClick={() => onPatch({ hot: c.hot.includes(i) ? c.hot.filter(h => h !== i) : [...c.hot, i].sort((a, b) => a - b) })}>{w || '\u00a0'}</button>
            {i < words.length - 1 && <button type="button" className="cap-split" aria-label={`Split after ${w}`} title="Split here" onClick={() => onSplit(i)} />}
          </span>
        ))}
      </div>
      <div className="ed-row side-small">
        <label>Text colour <input type="color" value={c.color} onChange={e => onPatch({ color: e.target.value })} /></label>
        <label>Word colour <input type="color" value={c.hotColor} onChange={e => onPatch({ hotColor: e.target.value })} /></label>
      </div>
      <div className="ed-row">
        <button type="button" disabled={!next || c.text.length + next.text.length + 1 > CAPTION_MAX} onClick={onJoin}>Join with next</button>
        <button type="button" className="danger" onClick={onRemove}>Delete</button>
      </div>
    </div>
  )
}
