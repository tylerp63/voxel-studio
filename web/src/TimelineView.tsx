import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'
import { clipName, trackOf, trimClip } from './clips.ts'
import type { Placed } from './clips.ts'
import { clock, MAX_LANE, snap, trimEnd, trimStart } from './edit.ts'
import type { Engine, Sound } from './engine.ts'
import { soundName } from './types.ts'
import { effectName } from './panels/Clips.tsx'
import type { Range } from './pacing.ts'
import type { Caption, Clip, Cue, OpenProject, Timeline, Word } from './types.ts'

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
  /** The part chosen for a cut, zoom or speed change, in frames of the finished video. */
  range: Range | null
  openCaption: string | null
  onCaption: (c: Caption) => void
  engine: Engine
  selected: ReadonlySet<string>
  chosenClips: ReadonlySet<string>
  snapping: boolean
  /** A click on a clip or the voice splits there. */
  razor: boolean
  onSelect: (ids: ReadonlySet<string>) => void
  onSelectClips: (ids: ReadonlySet<string>) => void
  onSplit: (second: number) => void
  /** index: the place in the list as it is now. */
  onMoveClips: (ids: ReadonlySet<string>, index: number) => void
  onTrimClip: (id: string, side: 'start' | 'end', patch: Partial<Clip>, key: string) => void
  onPatch: (ids: ReadonlySet<string>, patch: (c: Cue) => Partial<Cue>, key: string) => void
  onMuteVoice: () => void
}

/** A bed of music, not a sound effect that happens to say "no music". */
function isMusic(c: Cue): boolean {
  if (c.source.kind === 'mc') {
    const folder = c.source.path.split('/')[0].toLowerCase()
    return folder === 'music' || folder === 'musics'
  }
  const name = soundName(c.source).toLowerCase()
  return name.includes('music') && !name.includes('no music')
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

/** Calls move until the button is let go. The scroller holds the pointer: a block can be drawn again or go away during a drag. */
function follow(el: HTMLElement, pointerId: number, move: (e: PointerEvent) => void, end: (cancelled: boolean) => void) {
  let cancelled = false
  const cancel = () => { cancelled = true }
  el.setPointerCapture(pointerId)
  el.addEventListener('pointermove', move)
  el.addEventListener('pointercancel', cancel)
  el.addEventListener('lostpointercapture', () => {
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointercancel', cancel)
    end(cancelled)
  }, { once: true })
}

function gripAt(e: ReactPointerEvent<HTMLElement>): Grip {
  const box = e.currentTarget.getBoundingClientRect()
  const edge = Math.min(EDGE_PX, box.width / 4)
  return e.clientX - box.left < edge ? 'start' : box.right - e.clientX < edge ? 'end' : 'move'
}

/** The wave of a piece of a sound, or null when nothing of it is left. */
function slice({ peaks, buffer }: Pick<Sound, 'peaks' | 'buffer'>, from: number, to: number): Float32Array | null {
  const per = peaks.length / buffer.duration
  const a = Math.floor(from * per)
  const some = a === 0 && to >= buffer.duration ? peaks : peaks.subarray(a, Math.max(a + 2, Math.ceil(to * per)))
  return some.length > 1 ? some : null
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

const CueBlock = memo(function CueBlock({ cue, nth, left, width, skip, len, sound, failed, selected, reachable, top, onGrab, onFocus }: {
  cue: Cue; nth: number; left: number; width: number; skip: number; len: number; sound: Sound | null; failed: boolean; selected: boolean; reachable: boolean; top?: number
  onGrab: (e: ReactPointerEvent<HTMLElement>, c: Cue, nth: number) => void
  onFocus: (c: Cue) => void
}) {
  const peaks = useMemo(() => sound && slice(sound, skip, skip + len), [sound, skip, len])
  const name = soundName(cue.source)
  const topPos = top !== undefined ? top : cue.lane * LANE + 2
  return (
    <button
      type="button" data-cue={cue.id} tabIndex={reachable ? 0 : -1} aria-pressed={selected}
      className={`cue cue-${family(cue)}${cue.mute ? ' cue-muted' : ''}${failed ? ' cue-failed' : ''}`}
      style={{ left, width, top: topPos }}
      title={failed ? `${name}: this sound could not be loaded` : name}
      aria-label={`${name}, lane ${cue.lane + 1}${cue.mute ? ', muted' : ''}`}
      onPointerDown={e => onGrab(e, cue, nth)}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) onFocus(cue) }}
    >
      {peaks && <Wave peaks={peaks} className="cue-wave" />}
      {width > 34 && <span className="cue-name">{name}</span>}
    </button>
  )
})

const ClipBlock = memo(function ClipBlock({ placed: { clip, at, len }, zoom, nth, selected, onGrab, onFocus }: {
  placed: Placed; zoom: number; nth: number; selected: boolean
  onGrab: (e: ReactPointerEvent<HTMLElement>, id: string) => void
  onFocus: (id: string) => void
}) {
  const what = clipName(clip)
  const text = `${what && `${what} · `}${len.toFixed(2)} s`
  return (
    <button type="button" data-clip={clip.id} aria-pressed={selected} className={`clip${clip.hold ? ' clip-freeze' : what && ' clip-speed'}`}
      style={{ left: at * zoom, width: Math.max(3, len * zoom - 1) }} title={`Clip ${nth}, ${text}`} aria-label={`Clip ${nth}, ${text}`}
      onPointerDown={e => onGrab(e, clip.id)} onFocus={e => { if (e.currentTarget.matches(':focus-visible')) onFocus(clip.id) }}>
      {clip.fadeIn > 0 && <i className="clip-in" style={{ width: Math.min(len, clip.fadeIn) * zoom }} />}
      {clip.fadeOut > 0 && <i className="clip-out" style={{ width: Math.min(len, clip.fadeOut) * zoom }} />}
      {len * zoom > 46 && <span>{text}</span>}
    </button>
  )
})

export function TimelineView({ project, timeline, words, range, openCaption, onCaption, engine, selected, chosenClips, snapping, razor, onSelect, onSelectClips, onSplit, onMoveClips, onTrimClip, onPatch, onMuteVoice }: Props) {
  const { fps } = timeline
  const track = trackOf(timeline)
  const total = track.seconds
  const scroller = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  const [asked, setAsked] = useState<number | null>(null)            // null: fit the whole video
  const fit = Math.max(1, (room - GUTTER - 16) / total)
  const most = Math.max(MAX_ZOOM, fit * 4)                           // a very short video already fits at a high zoom
  const [pinned, setPinned] = useState<number | null>(null)          // an edge that is dragged changes the length, and the zoom must not follow
  const zoom = pinned ?? (asked === null ? fit : Math.max(fit, Math.min(most, asked)))
  const width = total * zoom
  const place = (a: number, b: number) => ({ left: (a / fps) * zoom, width: Math.max(2, ((b - a) / fps) * zoom) })
  const remade = new Set(timeline.shots.filter(s => s.clean === (timeline.captions !== null)).map(s => Math.round((s.start / project.video.fps) * fps)))
  const keepAt = useRef<{ time: number; x: number } | null>(null)
  const dragging = useRef(false)
  const [guide, setGuide] = useState<number | null>(null)
  const [drop, setDrop] = useState<number | null>(null)              // where the dragged clips would land
  const lastClip = useRef<string | null>(null)

  const now = useRef({ timeline, zoom, selected, chosenClips, snapping, razor, fit, most })
  useLayoutEffect(() => { now.current = { timeline, zoom, selected, chosenClips, snapping, razor, fit, most } })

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

  const secondAt = useCallback((clientX: number) => {
    const view = scroller.current!
    return (clientX - view.getBoundingClientRect().left + view.scrollLeft - GUTTER) / now.current.zoom
  }, [])
  /** What a dragged thing sticks to, in finished seconds. */
  const pointsOf = useCallback((t: Timeline, not?: ReadonlySet<string>) => {
    const placed = trackOf(t)
    const at = (frame: number) => placed.place(frame / t.fps) ?? []
    return [placed.seconds, engine.time, ...placed.clips.map(c => c.at), ...project.cuts.flatMap(at), ...t.cues.filter(c => !not?.has(c.id)).flatMap(c => at(c.frame))]
  }, [engine, project.cuts])

  const scrub = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    dragging.current = true
    engine.seek(secondAt(e.clientX))
    follow(scroller.current!, e.pointerId, m => engine.seek(secondAt(m.clientX)), () => { dragging.current = false })
  }
  const splitHere = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const at = secondAt(e.clientX)
    onSplit(snapping && !e.altKey ? snap(at, pointsOf(timeline), SNAP_PX / zoom) : at)
  }

  const grab = useCallback((e: ReactPointerEvent<HTMLElement>, cue: Cue, nth: number) => {
    if (e.button !== 0) return
    e.stopPropagation()
    const was = now.current.selected
    if (e.ctrlKey || e.shiftKey || e.metaKey) {
      const next = new Set(was)
      if (!next.delete(cue.id)) next.add(cue.id)
      onSelect(next)
      return
    }
    const ids = was.has(cue.id) ? was : new Set([cue.id])
    if (ids !== was) onSelect(ids)

    const before = now.current.timeline
    const px = now.current.zoom
    const placed = trackOf(before)
    const seconds = engine.seconds(cue)
    const heard = placed.heard(cue, fps, seconds ?? 0.3)[nth]
    if (!heard) return
    const wanted = ids.size > 1 ? 'move' : gripAt(e)
    // where a cut takes the rest away is not an end of the sound
    const grip = (wanted === 'start' && heard.skip > 0) || (wanted === 'end' && heard.cut) ? 'move' : wanted
    const moving = before.cues.filter(c => ids.has(c.id))
    const origin = new Map(moving.map(c => [c.id, c]))
    const natural = cue.dur === null ? seconds : null
    const firstFrame = Math.min(...moving.map(c => c.frame))
    const lastFrame = Math.max(...moving.map(c => c.frame))
    const topLane = Math.min(...moving.map(c => c.lane))
    const bottomLane = Math.max(...moving.map(c => c.lane))
    const points = pointsOf(before, ids)
    const key = `drag ${cue.id} ${performance.now()}`
    const x0 = e.clientX
    const y0 = e.clientY
    const anchor = heard.at + (grip === 'end' ? heard.len : 0)
    let moved = false

    follow(scroller.current!, e.pointerId, m => {
      if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return
      moved = true
      dragging.current = true
      const at = anchor + (m.clientX - x0) / px
      const hit = m.altKey || !now.current.snapping ? at : snap(at, points, SNAP_PX / px)
      setGuide(hit === at ? null : hit)
      const d = hit - anchor
      if (grip === 'move') {
        const by = d === 0 ? 0 : (placed.locate(hit).second - heard.skip) * fps - cue.frame
        const frames = Math.round(Math.min(Math.max(by, -firstFrame), before.frames - 1 - lastFrame) * 1e4) / 1e4
        const lanes = isMusic(cue) ? 0 : Math.min(Math.max(Math.round((m.clientY - y0) / LANE), -topLane), MAX_LANE - bottomLane)
        onPatch(ids, c => {
          const o = origin.get(c.id)                                 // none: a redo during the drag brought this one back
          return o ? { frame: o.frame + frames, lane: o.lane + lanes } : {}
        }, key)
      } else if (seconds !== null) {
        onPatch(ids, () => grip === 'start' ? trimStart(cue, seconds, d, before, placed.locate(heard.at).part.rate) : trimEnd(seconds, d * (seconds / heard.len), natural), key)
      }
    }, () => {
      dragging.current = false
      setGuide(null)
      if (!moved && ids.size > 1) onSelect(new Set([cue.id]))
    })
  }, [engine, fps, onPatch, onSelect, pointsOf])

  const grabClip = useCallback((e: ReactPointerEvent<HTMLElement>, id: string) => {
    if (e.button !== 0 || now.current.razor) return                  // the row itself splits
    e.stopPropagation()
    const { timeline: before, zoom: px, chosenClips: was } = now.current
    const { clips, seconds } = trackOf(before)
    const nth = clips.findIndex(c => c.clip.id === id)
    if (e.shiftKey) {
      const from = Math.max(0, clips.findIndex(c => c.clip.id === lastClip.current))
      return onSelectClips(new Set(clips.slice(Math.min(from, nth), Math.max(from, nth) + 1).map(c => c.clip.id)))
    }
    lastClip.current = id
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(was)
      if (!next.delete(id)) next.add(id)
      return onSelectClips(next)
    }
    const grip = gripAt(e)
    const ids = was.has(id) && grip === 'move' ? was : new Set([id])
    if (ids !== was) onSelectClips(ids)
    const { clip } = clips[nth]
    const key = `clip ${id} ${performance.now()}`
    const x0 = e.clientX
    let moved = false
    let index: number | null = null

    follow(scroller.current!, e.pointerId, m => {
      if (!moved && Math.abs(m.clientX - x0) < 4) return
      if (!moved && grip !== 'move') {
        engine.pause()
        setPinned(px)
      }
      moved = true
      dragging.current = true
      if (grip === 'move') {
        const second = secondAt(m.clientX)
        index = clips.filter(c => c.at + c.len / 2 < second).length
        return setDrop(clips[index]?.at ?? seconds)
      }
      let d = (m.clientX - x0) / px
      if (!clip.hold && now.current.snapping && !m.altKey) {          // to a change of shot, and to where another clip was cut
        const edge = clip[grip] / fps
        const points = [...project.cuts, ...before.clips.filter(c => c !== clip).flatMap(c => [c.start, c.end])].map(f => f / fps)
        d = (snap(edge + d * clip.rate, points, (SNAP_PX / px) * clip.rate) - edge) / clip.rate
      }
      onTrimClip(id, grip, trimClip(before, clip, grip, d), key)
    }, cancelled => {
      dragging.current = false
      setPinned(null)
      setDrop(null)
      if (index !== null && !cancelled) onMoveClips(ids, index)
      if (!moved && ids.size > 1) onSelectClips(new Set([id]))
    })
  }, [engine, fps, onMoveClips, onSelectClips, onTrimClip, project.cuts, secondAt])

  const focusCue = useCallback((c: Cue) => onSelect(new Set([c.id])), [onSelect])
  const focusClip = useCallback((id: string) => onSelectClips(new Set([id])), [onSelectClips])

  const step = [0.1, 0.25, 0.5, 1, 2, 5, 10].find(s => s * zoom >= 64) ?? 10
  const marks = Array.from({ length: Math.floor(total / step) + 1 }, (_, i) => i * step)
  const music = timeline.cues.filter(isMusic)
  const effects = timeline.cues.filter(c => !isMusic(c))
  const lanes = Math.max(3, ...effects.map(c => c.lane + 2))
  const base = engine.voicePeaks
  const voice = useMemo(() => (base ? track.parts.filter(p => !p.hold).map(p => {
    const end = Math.min(p.b, base.buffer.duration)
    return { at: p.at, len: (end - p.a) / p.rate, peaks: end > p.a ? slice(base, p.a, end) : null }
  }) : []), [base, track])
  const said = useMemo(() => words.flatMap(w => track.spans(w.s, w.e).map(x => ({ w: w.w, ...x }))).sort((a, b) => a.at - b.at), [words, track])
  const reachableMusic = music.find(c => selected.has(c.id))?.id ?? music[0]?.id
  const reachableSounds = effects.find(c => selected.has(c.id))?.id ?? effects[0]?.id

  return (
    <section className="tl" aria-label="Timeline">
      <div className="tl-scroll" ref={scroller}>
        <div className="tl-body" style={{ width: width + GUTTER + 16 }}>
          <div className="tl-top" onPointerDown={scrub}>
            <span className="tl-gutter">Shots</span>
            <div className="tl-ruler">
              {marks.map(m => <span key={m} className="tl-mark num" style={{ left: m * zoom }}>{step >= 1 ? `${m}s` : m.toFixed(step < 0.5 ? 2 : 1)}</span>)}
              {project.cuts.flatMap((f, i) => track.spans(f / fps, (project.cuts[i + 1] ?? timeline.frames) / fps).map(x => (
                <span key={`${f} ${x.at}`} className={`tl-shot num${remade.has(Math.round(f)) ? ' tl-remade' : ''}`} style={{ left: x.at * zoom, width: (x.end - x.at) * zoom }} title={`Shot ${i + 1}, starts at ${clock(x.at)}${remade.has(Math.round(f)) ? ', new version' : ''}`}>{i + 1}</span>
              )))}
            </div>
          </div>
          <div className={`tl-clips${razor ? ' tl-razor' : ''}`} onPointerDown={e => { if (razor) return splitHere(e); onSelect(new Set()); scrub(e) }}>
            <span className="tl-gutter" onPointerDown={e => e.stopPropagation()}>Clips</span>
            <div className="tl-strip" style={{ width }}>
              {track.clips.map((c, i) => <ClipBlock key={c.clip.id} placed={c} zoom={zoom} nth={i + 1} selected={chosenClips.has(c.clip.id)} onGrab={grabClip} onFocus={focusClip} />)}
              {drop !== null && <span className="tl-drop" style={{ left: Math.min(width - 3, Math.max(0, drop * zoom - 1)) }} />}
            </div>
          </div>
          <div className="tl-music" style={{ height: Math.max(56, music.length * LANE + 8) }} onPointerDown={e => { onSelect(new Set()); scrub(e) }}>
            <span className="tl-gutter" onPointerDown={e => e.stopPropagation()}>Music</span>
            <div className="tl-strip" style={{ width }}>
              {music.flatMap((c, i) => track.heard(c, fps, engine.seconds(c) ?? 0.3).map((h, j) => (
                <CueBlock key={`${c.id} ${j}`} cue={c} nth={j} left={h.at * zoom} width={Math.max(5, h.len * zoom)} skip={h.skip} len={h.len} sound={engine.sound(c)}
                  failed={engine.error(c) !== null} selected={selected.has(c.id)} reachable={j === 0 && c.id === reachableMusic} top={i * LANE + 2} onGrab={grab} onFocus={focusCue} />
              )))}
            </div>
          </div>
          <div className={`tl-voice${razor ? ' tl-razor' : ''}`} onPointerDown={razor ? splitHere : scrub}>
            <span className="tl-gutter" onPointerDown={e => e.stopPropagation()}>
              {timeline.voice.kind !== 'none' && (
                <button className="quiet tl-mutevoice" aria-pressed={timeline.voice.mute} onClick={onMuteVoice} title={timeline.voice.mute ? 'Muted. Click to hear it again' : 'Click to mute'}>
                  {timeline.voice.kind === 'voice' ? 'Voice' : 'Old mix'}{timeline.voice.mute && ' off'}
                </button>
              )}
            </span>
            <div className={`tl-strip${timeline.voice.mute ? ' tl-off' : ''}`} style={{ width }}>
              {voice.map((v, i) => v.peaks && <div key={i} className="tl-voicepart" style={{ left: v.at * zoom, width: v.len * zoom }}><Wave peaks={v.peaks} className="tl-voicewave" /></div>)}
              {zoom >= WORDS_FROM && said.map((w, i) => {
                const space = ((said[i + 1]?.at ?? w.end + 1) - w.at) * zoom
                return space > w.w.length * 5.5 && <span key={i} className="tl-word" style={{ left: w.at * zoom, width: space }}>{w.w}</span>
              })}
            </div>
          </div>
          {timeline.captions && (
            <div className="tl-captions" onPointerDown={scrub}>
              <span className="tl-gutter" onPointerDown={e => e.stopPropagation()}>Captions</span>
              <div className="tl-strip" style={{ width }}>
                {timeline.captions.items.flatMap(c => track.spans(c.s, c.e).map(x => (
                  <button key={`${c.id} ${x.at}`} type="button" tabIndex={-1} className="tl-caption" aria-pressed={openCaption === c.id} title={c.text}
                    style={{ left: x.at * zoom, width: Math.max(3, (x.end - x.at) * zoom - 1) }} onPointerDown={e => e.stopPropagation()} onClick={() => onCaption(c)}>{c.text}</button>
                )))}
              </div>
            </div>
          )}
          <div className="tl-lanes" style={{ height: lanes * LANE }} onPointerDown={e => { onSelect(new Set()); scrub(e) }}>
            <span className="tl-gutter">Sounds</span>
            <div className="tl-cues" style={{ width }}>
              {project.cuts.flatMap(f => track.place(f / fps) ?? []).map(at => <span key={at} className="tl-cut" style={{ left: at * zoom }} />)}
              {effects.flatMap(c => track.heard(c, fps, engine.seconds(c) ?? 0.3).map((h, j) => (
                <CueBlock key={`${c.id} ${j}`} cue={c} nth={j} left={h.at * zoom} width={Math.max(5, h.len * zoom)} skip={h.skip} len={h.len} sound={engine.sound(c)}
                  failed={engine.error(c) !== null} selected={selected.has(c.id)} reachable={j === 0 && c.id === reachableSounds} onGrab={grab} onFocus={focusCue} />
              )))}
              {guide !== null && <span className="tl-guide" style={{ left: guide * zoom }} />}
            </div>
          </div>
          <div className="tl-edits" style={{ width }} aria-hidden>
            {track.clips.slice(1).map(c => <i key={c.clip.id} className="tl-join" style={{ left: c.at * zoom }} />)}
            {timeline.effects.flatMap(x => track.spans(x.start / fps, x.end / fps).map(s => <span key={`${x.id} ${s.at}`} className="tl-effect" style={place(s.at * fps, s.end * fps)}>{effectName(x)}</span>))}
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
