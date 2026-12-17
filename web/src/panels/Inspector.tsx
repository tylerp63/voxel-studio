import { useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
import { DEFAULT_CUE, soundName } from '../types.ts'
import type { Cue } from '../types.ts'
import { CopyIcon, MuteIcon, PlayIcon, SwapIcon, TrashIcon } from './icons.tsx'
import { parseNumber, pitchToSemitones, roundTo, semitonesToPitch } from './logic.ts'
import './panels.css'

interface FieldProps {
  id: string
  label: string
  unit?: string
  /** In display units. */
  value: number
  min: number
  max: number
  /** Slider range; omit for a number box only. */
  slider?: [number, number]
  step?: number
  decimals: number
  disabled?: boolean
  onSet: (v: number) => void
  onReset?: () => void
  children?: ReactNode
}

/** Label, slider and a number box. Typed values commit on Enter or blur; Escape restores. */
export function Field({ id, label, unit, value, min, max, slider, step, decimals, disabled, onSet, onReset, children }: FieldProps) {
  const [draft, setDraft] = useState<string | null>(null)

  // A value that rounds to what is already shown is not a change.
  const send = (v: number) => {
    const c = Math.min(max, Math.max(min, v))
    if (roundTo(c, decimals) !== roundTo(value, decimals)) onSet(c)
  }
  const commit = () => {
    if (draft === null) return
    const v = parseNumber(draft, min, max)
    setDraft(null)
    if (v !== null) send(v)
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation()
    if (e.key === 'Enter') commit()
    else if (e.key === 'Escape') setDraft(null)
  }

  return (
    <div className="insp-field">
      <div className="insp-label">
        <label htmlFor={`${id}-num`}>{label}</label>
        {onReset && <button type="button" className="insp-reset quiet" aria-label={`Reset ${label}`} onClick={onReset}>Reset</button>}
      </div>
      <div className="insp-control">
        {slider && (
          <input
            type="range"
            aria-label={`${label} slider`}
            min={slider[0]}
            max={slider[1]}
            step={step}
            disabled={disabled}
            value={Math.min(slider[1], Math.max(slider[0], value))}
            onChange={e => send(e.target.valueAsNumber)}
          />
        )}
        <span className="insp-box">
          <input
            id={`${id}-num`}
            type="text"
            inputMode="decimal"
            className="num"
            disabled={disabled}
            value={draft ?? value.toFixed(decimals)}
            onChange={e => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={onKey}
          />
          {unit && <span className="insp-unit dim" aria-hidden="true">{unit}</span>}
        </span>
      </div>
      {children}
    </div>
  )
}

const KIND_TEXT = { mc: 'Minecraft sound', el: 'Made with AI', clip: 'Recording from your original script', upload: 'Your file' } as const

export function Inspector({ cue, where, fps, seconds, error, onChange, onPreview, onSwap, onDuplicate, onDelete }: {
  cue: Cue
  where: string
  fps: number
  seconds: number | null
  error: string | null
  onChange: (patch: Partial<Cue>) => void
  onPreview: () => void
  onSwap: () => void
  onDuplicate: () => void
  onDelete: () => void
}) {
  const reset = <K extends 'pitch' | 'offset' | 'dur' | 'fadeIn' | 'fadeOut' | 'muffle' | 'duck'>(key: K) =>
    cue[key] !== DEFAULT_CUE[key] ? () => onChange({ [key]: DEFAULT_CUE[key] }) : undefined
  const natural = cue.dur === null

  return (
    <section className="insp" aria-label="Sound settings" key={cue.id}>
      <header className="insp-head">
        <h2 className="insp-name">{soundName(cue.source)}</h2>
        <p className="dim">{KIND_TEXT[cue.source.kind]}</p>
        {error
          ? <p className="error" role="alert">{error}</p>
          : <p className="dim num">{seconds === null ? 'Loading length...' : `Plays for ${seconds.toFixed(2)} s`}</p>}
        <div className="insp-buttons">
          <button type="button" onClick={onPreview}><PlayIcon />Play</button>
          <button type="button" onClick={onSwap}><SwapIcon />Swap sound</button>
          <button type="button" onClick={onDuplicate}><CopyIcon />Duplicate</button>
          <button type="button" aria-pressed={cue.mute} onClick={() => onChange({ mute: !cue.mute })}><MuteIcon />Mute</button>
          <button type="button" className="danger" onClick={onDelete}><TrashIcon />Delete</button>
        </div>
        {cue.source.kind === 'clip' && (
          <p className="insp-note dim">This one was built by your original script, so it is kept as a recording. All settings still work.</p>
        )}
      </header>

      <div className="insp-group">
        <h3>Timing</h3>
        <Field id="insp-start" label={`Start${where}`} unit="s" value={roundTo(cue.frame / fps, 2)} min={0} max={3600} decimals={2}
          onSet={v => onChange({ frame: v * fps })} />
        <Field id="insp-length" label="Length" unit="s" value={cue.dur ?? seconds ?? 0} min={0.05} max={600} slider={[0.05, 30]} step={0.01} decimals={2}
          disabled={natural} onSet={v => onChange({ dur: v })} onReset={reset('dur')}>
          <label className="insp-check">
            <input
              type="checkbox"
              checked={natural}
              onChange={e => onChange({ dur: e.target.checked ? null : Math.max(0.05, seconds ?? 1) })}
            />
            Natural length
          </label>
        </Field>
        <Field id="insp-offset" label="Skip start" unit="s" value={cue.offset} min={0} max={600} slider={[0, 10]} step={0.01} decimals={2}
          onSet={v => onChange({ offset: v })} onReset={reset('offset')} />
      </div>

      <div className="insp-group">
        <h3>Sound</h3>
        <Field id="insp-volume" label="Volume" unit="%" value={roundTo(cue.level * 100, 0)} min={0} max={100} slider={[0, 100]} step={1} decimals={0}
          onSet={v => onChange({ level: v / 100 })} />
        <Field id="insp-pitch" label="Pitch" unit="st" value={roundTo(pitchToSemitones(cue.pitch), 1)} min={-24} max={24} slider={[-24, 24]} step={0.1} decimals={1}
          onSet={v => onChange({ pitch: semitonesToPitch(v) })} onReset={reset('pitch')} />
        <Field id="insp-muffle" label="Muffle" value={cue.muffle} min={0} max={400} slider={[0, 400]} step={1} decimals={0}
          onSet={v => onChange({ muffle: v })} onReset={reset('muffle')} />
      </div>

      <div className="insp-group">
        <h3>Fades</h3>
        <Field id="insp-fadein" label="Fade in" unit="s" value={cue.fadeIn} min={0} max={10} slider={[0, 2]} step={0.001} decimals={3}
          onSet={v => onChange({ fadeIn: v })} onReset={reset('fadeIn')} />
        <Field id="insp-fadeout" label="Fade out" unit="s" value={cue.fadeOut} min={0} max={10} slider={[0, 2]} step={0.001} decimals={3}
          onSet={v => onChange({ fadeOut: v })} onReset={reset('fadeOut')} />
      </div>

      <div className="insp-group">
        <h3>Voice</h3>
        <Field id="insp-duck" label="Quieter while talking" unit="%" value={roundTo((1 - cue.duck) * 100, 0)} min={0} max={100} slider={[0, 100]} step={1} decimals={0}
          onSet={v => onChange({ duck: roundTo(1 - v / 100, 4) })} onReset={reset('duck')} />
      </div>
    </section>
  )
}
