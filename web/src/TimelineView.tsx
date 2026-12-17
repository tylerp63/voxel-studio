import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { clock, MAX_LANE, snap, trimEnd, trimStart } from './edit.ts'
import type { Engine, Sound } from './engine.ts'
import { soundName } from './types.ts'
import { effectName, paceName } from './panels/Pacing.tsx'
import type { Range } from './pacing.ts'
import type { Caption, Cue, OpenProject, Timeline, Word } from './types.ts'

const GUTTER = 72
const LANE = 30
const SNAP_PX = 7
const EDGE_PX = 7
const MAX_ZOOM = 800
const WORDS_FROM = 90        // below this only a few odd words would fit

type Grip = 'move' | 'start' | 'end'

interface Props {
  project: OpenProject
  timeline: Timeline
  /** As they are said now. */
  words: Word[]
  /** The part chosen for a cut, zoom or speed change. */
  range: Range | null
  openCaption: string | null
  onCaption: (c: Caption) => void
  engine: Engine
  selected: ReadonlySet<string>
  snapping: boolean
  onSelect: (ids: ReadonlySet<string>) => void
  onPatch: (ids: ReadonlySet<string>, patch: (c: Cue) => Partial<Cue>, key: string) => void
  onMuteVoice: () => void
}

/** Colour by what the sound is, from the first folder of its path. */
function family(c: Cue): string {
  if (c.source.kind !== 'mc') return c.source.kind
  const folder = c.source.path.split('/')[0]
  if (['block', 'dig', 'step', 'tile'].includes(folder)) return 'block'
  if (['mob', 'entity', 'damage'].includes(folder)) return 'mob'
  if (['ambient', 'liquid', 'fire', 'portal'].includes(folder)) return 'air'
  return 'item'
}

const Wave = memo(function Wave({ peaks, className }: { peaks: Float32Array; className: string }) {
  const d = useMemo(() => {
    const top: string[] = []
    const low: string[] = []
    peaks.forEach((p, i) => {
      top.push(`${i} ${(50 - p * 48).toFixed(1)}`)
      low.push(`${i} ${(50 + p * 48).toFixed(1)}`)
    })
    return `M${[...top, ...low.reverse()].join('L')}Z`
  }, [peaks])
  return <svg className={className} viewBox={`0 0 ${peaks.length - 1} 100`} preserveAspectRatio="none" aria-hidden><path d={d} /></svg>
})

const CueBlock = memo(function CueBlock({ cue, left, width, sound, failed, selected, reachable, onGrab, onFocus }: {
  cue: Cue; left: number; width: number; sound: Sound | null; failed: boolean; selected: boolean; reachable: boolean
  onGrab: (e: ReactPointerEvent<HTMLElement>, c: Cue) => void
  onFocus: (c: Cue) => void
}) {
  const name = soundName(cue.source)
  return (
    <button
      type="button" data-cue={cue.id} tabIndex={reachable ? 0 : -1} aria-pressed={selected}
      className={`cue cue-${family(cue)}${cue.mute ? ' cue-muted' : ''}${failed ? ' cue-failed' : ''}`}
      style={{ left, width, top: cue.lane * LANE + 2 }}
      title={failed ? `${name}: this sound could not be loaded` : name}
      aria-label={`${name}, lane ${cue.lane + 1}${cue.mute ? ', muted' : ''}`}
      onPointerDown={e => onGrab(e, cue)}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) onFocus(cue) }}
    >
      {sound && <Wave peaks={sound.peaks} className="cue-wave" />}
      {width > 34 && <span className="cue-name">{name}</span>}
    </button>
  )
})

export function TimelineView({ project, timeline, words, range, openCaption, onCaption, engine, selected, snapping, onSelect, onPatch, onMuteVoice }: Props) {
  const { fps } = timeline
  const total = timeline.frames / fps
  const scroller = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const [asked, setAsked] = useState<number | null>(null)            // null: fit the whole video
  const fit = Math.max(1, (room - GUTTER - 16) / total)
  const most = Math.max(MAX_ZOOM, fit * 4)                           // a very short video already fits at a high zoom
  const zoom = asked === null ? fit : Math.max(fit, Math.min(most, asked))
  const width = total * zoom
  const place = (a: number, b: number) => ({ left: (a / fps) * zoom, width: Math.max(2, ((b - a) / fps) * zoom) })
  const remade = new Set(timeline.shots.filter(s => s.clean === (timeline.captions !== null)).map(s => Math.round((s.start / project.video.fps) * fps)))
  const keepAt = useRef<{ time: number; x: number } | null>(null)
  const dragging = useRef(false)
  const [guide, setGuide] = useState<number | null>(null)

  const now = useRef({ timeline, zoom, selected, snapping, fit, most })
  useLayoutEffect(() => { now.current = { timeline, zoom, selected, snapping, fit, most } })

  useLayoutEffect(() => {
    const el = scroller.current!
    const watch = new ResizeObserver(() => setRoom(el.clientWidth))
    watch.observe(el)
    setRoom(el.clientWidth)
    return () => watch.disconnect()
  }, [])

  // zoom around the mouse, or around the playhead for the slider
  const zoomTo = useCallback((next: number, x?: number) => {
    const el = scroller.current!
    const px = now.current.zoom
    const at = x ?? Math.min(el.clientWidth, Math.max(GUTTER, engine.time * px + GUTTER - el.scrollLeft))
    keepAt.current = { time: (el.scrollLeft + at - GUTTER) / px, x: at }
    setAsked(next <= now.current.fit * 1.001 ? null : Math.min(now.current.most, next))
  }, [engine])

  useLayoutEffect(() => {
    const k = keepAt.current
    if (k) scroller.current!.scrollLeft = k.time * zoom + GUTTER - k.x
    keepAt.current = null
  }, [zoom])

  useEffect(() => {
    const el = scroller.current!
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      zoomTo(now.current.zoom * Math.exp(-e.deltaY * 0.0022), e.clientX - el.getBoundingClientRect().left)
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [zoomTo])

  useEffect(() => engine.onTick((t, playing) => {
    const el = scroller.current!
    const x = t * zoom
    head.current!.style.transform = `translateX(${GUTTER + x}px)`
    if (!playing || dragging.current) return
    const seen = x - el.scrollLeft
    const view = el.clientWidth - GUTTER
    if (seen > view * 0.9 || seen < 0) el.scrollLeft = x - view * 0.15
  }), [engine, zoom])

  const scrub = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const el = e.currentTarget
    const view = scroller.current!
    el.setPointerCapture(e.pointerId)
    dragging.current = true
    const go = (clientX: number) => engine.seek((clientX - view.getBoundingClientRect().left + view.scrollLeft - GUTTER) / now.current.zoom)
    go(e.clientX)
    const move = (m: PointerEvent) => go(m.clientX)
    el.addEventListener('pointermove', move)
    el.addEventListener('lostpointercapture', () => {
      dragging.current = false
      el.removeEventListener('pointermove', move)
    }, { once: true })
  }

  const grab = useCallback((e: ReactPointerEvent<HTMLElement>, cue: Cue) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const el = e.currentTarget
    const was = now.current.selected
    if (e.ctrlKey || e.shiftKey || e.metaKey) {
      const next = new Set(was)
      if (!next.delete(cue.id)) next.add(cue.id)
      onSelect(next)
      return
    }
    const ids = was.has(cue.id) ? was : new Set([cue.id])
    if (ids !== was) onSelect(ids)

    const box = el.getBoundingClientRect()
    const edge = Math.min(EDGE_PX, box.width / 4)
    const grip: Grip = ids.size > 1 ? 'move' : e.clientX - box.left < edge ? 'start' : box.right - e.clientX < edge ? 'end' : 'move'
    const before = now.current.timeline
    const px = now.current.zoom
    const moving = before.cues.filter(c => ids.has(c.id))
    const origin = new Map(moving.map(c => [c.id, c]))
    const seconds = engine.seconds(cue)
    const natural = cue.dur === null ? seconds : null
    const firstFrame = Math.min(...moving.map(c => c.frame))
    const lastFrame = Math.max(...moving.map(c => c.frame))
    const topLane = Math.min(...moving.map(c => c.lane))
    const bottomLane = Math.max(...moving.map(c => c.lane))
    const points = [0, total, engine.time, ...project.cuts.map(f => f / fps), ...before.cues.filter(c => !ids.has(c.id)).map(c => c.frame / fps)]
    const key = `drag ${cue.id} ${performance.now()}`
    const x0 = e.clientX
    const y0 = e.clientY
    const anchor = cue.frame / fps + (grip === 'end' ? seconds ?? 0 : 0)
    let moved = false
    el.setPointerCapture(e.pointerId)

    const move = (m: PointerEvent) => {
      if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return
      moved = true
      dragging.current = true
      const at = anchor + (m.clientX - x0) / px
      const hit = m.altKey || !now.current.snapping ? at : snap(at, points, SNAP_PX / px)
      setGuide(hit === at ? null : hit)
      const d = hit - anchor
      if (grip === 'move') {
        const frames = Math.min(Math.max(d * fps, -firstFrame), before.frames - 1 - lastFrame)
        const lanes = Math.min(Math.max(Math.round((m.clientY - y0) / LANE), -topLane), MAX_LANE - bottomLane)
        onPatch(ids, c => {
          const o = origin.get(c.id)                                 // none: a redo during the drag brought this one back
          return o ? { frame: o.frame + frames, lane: o.lane + lanes } : {}
        }, key)
      } else if (seconds !== null) {
        onPatch(ids, () => grip === 'start' ? trimStart(cue, seconds, d, before) : trimEnd(seconds, d, natural), key)
      }
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('lostpointercapture', () => {
      dragging.current = false
      setGuide(null)
      el.removeEventListener('pointermove', move)
      if (!moved && ids.size > 1) onSelect(new Set([cue.id]))
    }, { once: true })
  }, [engine, fps, onPatch, onSelect, project.cuts, total])

  const focusCue = useCallback((c: Cue) => onSelect(new Set([c.id])), [onSelect])

  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10].find(s => s * zoom >= 64) ?? 10
  const marks = Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => i * step)
  const lanes = Math.max(3, ...timeline.cues.map(c => c.lane + 2))
  const base = engine.voicePeaks
  const reachable = timeline.cues.find(c => selected.has(c.id))?.id ?? timeline.cues[0]?.id

  return (
    <section className="tl" aria-label="Timeline">
      <div className="tl-scroll" ref={scroller}>
        <div className="tl-body" style={{ width: width + GUTTER + 16 }}>
          <div className="tl-top" onPointerDown={scrub}>
            <span className="tl-gutter">Shots</span>
            <div className="tl-ruler">
              {marks.map(m => <span key={m} className="tl-mark num" style={{ left: m * zoom }}>{step >= 1 ? `${m}s` : m.toFixed(step < 0.5 ? 2 : 1)}</span>)}
              {project.cuts.map((f, i) => f < timeline.frames && (
                <span key={f} className={`tl-shot num${remade.has(Math.round(f)) ? ' tl-remade' : ''}`} style={{ left: (f / fps) * zoom, width: (((project.cuts[i + 1] ?? timeline.frames) - f) / fps) * zoom }} title={`Shot ${i + 1}, starts at ${clock(f / fps)}${remade.has(Math.round(f)) ? ', new version' : ''}`}>{i + 1}</span>
              ))}
            </div>
          </div>
          <div className="tl-voice" onPointerDown={scrub}>
            <span className="tl-gutter" onPointerDown={e => e.stopPropagation()}>
              {timeline.voice.kind !== 'none' && (
                <button className="quiet tl-mutevoice" aria-pressed={timeline.voice.mute} onClick={onMuteVoice} title={timeline.voice.mute ? 'Muted. Click to hear it again' : 'Click to mute'}>
                  {timeline.voice.kind === 'voice' ? 'Voice' : 'Old mix'}{timeline.voice.mute && ' off'}
                </button>
              )}
            </span>
            <div className={`tl-strip${timeline.voice.mute ? ' tl-off' : ''}`} style={{ width }}>
              {base && <div style={{ width: base.buffer.duration * zoom }}><Wave peaks={base.peaks} className="tl-voicewave" /></div>}
              {zoom >= WORDS_FROM && words.map((w, i) => {
                const space = ((words[i + 1]?.s ?? w.e + 1) - w.s) * zoom
                return space > w.w.length * 5.5 && <span key={i} className="tl-word" style={{ left: w.s * zoom, width: space }}>{w.w}</span>
              })}
            </div>
          </div>
          {timeline.captions && (
            <div className="tl-captions" onPointerDown={scrub}>
              <span className="tl-gutter" onPointerDown={e => e.stopPropagation()}>Captions</span>
              <div className="tl-strip" style={{ width }}>
                {timeline.captions.items.map(c => (
                  <button key={c.id} type="button" tabIndex={-1} className="tl-caption" aria-pressed={openCaption === c.id} title={c.text}
                    style={{ left: c.s * zoom, width: Math.max(3, (c.e - c.s) * zoom - 1) }} onPointerDown={e => e.stopPropagation()} onClick={() => onCaption(c)}>{c.text}</button>
                ))}
              </div>
            </div>
          )}
          <div className="tl-lanes" style={{ height: lanes * LANE }} onPointerDown={e => { onSelect(new Set()); scrub(e) }}>
            <span className="tl-gutter">Sounds</span>
            <div className="tl-cues" style={{ width }}>
              {project.cuts.map(f => <span key={f} className="tl-cut" style={{ left: (f / fps) * zoom }} />)}
              {timeline.cues.map(c => (
                <CueBlock key={c.id} cue={c} left={(c.frame / fps) * zoom} width={Math.max(5, (engine.seconds(c) ?? 0.3) * zoom)} sound={engine.sound(c)}
                  failed={engine.error(c) !== null} selected={selected.has(c.id)} reachable={c.id === reachable} onGrab={grab} onFocus={focusCue} />
              ))}
              {guide !== null && <span className="tl-guide" style={{ left: guide * zoom }} />}
            </div>
          </div>
          <div className="tl-edits" style={{ width }} aria-hidden>
            {timeline.effects.map(x => <span key={x.id} className="tl-effect" style={place(x.start, x.end)}>{effectName(x)}</span>)}
            {timeline.pace.map(p => <span key={p.id} className={p.rate ? 'tl-speed' : 'tl-taken'} style={place(p.start, p.end)}>{paceName(p.rate)}</span>)}
            {range && <span className="tl-range" style={place(range.start, range.end)} />}
          </div>
          <div className="tl-head" ref={head} />
        </div>
      </div>
      <label className="tl-zoom">
        <span className="dim">Zoom</span>
        <input type="range" min={0} max={1} step={0.01} value={Math.log(zoom / fit) / Math.log(most / fit)} onChange={e => zoomTo(fit * (most / fit) ** Number(e.target.value))} />
        <button className="quiet" onClick={() => setAsked(null)}>Fit</button>
      </label>
    </section>
  )
}
