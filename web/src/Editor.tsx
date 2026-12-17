import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { api } from './api.ts'
import * as e from './edit.ts'
import './editor.css'
import { Engine } from './engine.ts'
import { Inspector } from './panels/Inspector.tsx'
import { SoundLibrary } from './panels/SoundLibrary.tsx'
import { Player } from './Player.tsx'
import { TimelineView } from './TimelineView.tsx'
import { soundName } from './types.ts'
import type { Cue, ExportResult, OpenProject, Source, Timeline } from './types.ts'
import { useAutosave } from './useAutosave.ts'

type Exporting = { kind: 'idle' } | { kind: 'running' } | { kind: 'done'; file: ExportResult } | { kind: 'failed'; message: string }

interface Props {
  project: OpenProject
  onClose: () => void
  onReload: () => void
}

const SHORTCUTS = [
  ['Space', 'Play or pause'], ['← →', 'One frame (with Shift: one second)'], ['Home, End', 'Start, end'], ['[ ]', 'Previous or next sound'],
  [', .', 'Nudge the sound one frame'], ['D', 'Duplicate'], ['M', 'Mute'], ['Delete', 'Remove'], ['Ctrl+Z, Ctrl+Y', 'Undo, redo'],
  ['Ctrl+wheel', 'Zoom the timeline'], ['Ctrl+click', 'Select several'], ['Alt while dragging', 'No snapping'],
]

const typing = (t: Element | null) => t instanceof HTMLTextAreaElement || (t instanceof HTMLInputElement && !['range', 'checkbox', 'button'].includes(t.type))

/** Owns the audio engine: made once per opened project, closed with it. */
export function Editor(props: Props) {
  const [engine, setEngine] = useState<Engine | null>(null)
  useEffect(() => {
    const made = new Engine(props.project)
    setEngine(made)
    return () => made.dispose()
  }, [props.project])
  return engine && <Workspace {...props} engine={engine} />
}

function Workspace({ project, engine, onClose, onReload }: Props & { engine: Engine }) {
  const [history, setHistory] = useState(() => e.start(project.timeline))
  const timeline = history.now
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [swapping, setSwapping] = useState(false)
  const [snapping, setSnapping] = useState(true)
  const [exporting, setExporting] = useState<Exporting>({ kind: 'idle' })
  const [problem, setProblem] = useState<string | null>(null)
  const [noticed, setNoticed] = useState(false)
  const help = useRef<HTMLDialogElement>(null)
  const { state: save, flush, keepMine } = useAutosave(project, timeline)
  useSyncExternalStore(engine.subscribe, engine.getVersion)

  const picked = timeline.cues.filter(c => selected.has(c.id))
  const one: Cue | null = picked.length === 1 ? picked[0] : null
  const framesOf = (c: Cue) => (engine.seconds(c) ?? 0.3) * timeline.fps

  useEffect(() => engine.update(timeline), [engine, timeline])
  const loadVoice = useCallback(() => {
    setProblem(null)
    engine.loadVoice().catch((x: Error) => setProblem(`The voice could not be loaded: ${x.message}`))
  }, [engine])
  useEffect(loadVoice, [loadVoice])
  useEffect(() => {
    document.title = `${project.title} · Voxel Studio`
    return () => { document.title = 'Voxel Studio' }
  }, [project.title])

  const change = useCallback((f: (t: Timeline) => Timeline, key = '') => {
    setHistory(h => e.edit(h, f(h.now), key))
    setExporting(x => (x.kind === 'running' ? x : { kind: 'idle' }))
  }, [])
  const patch = useCallback((ids: ReadonlySet<string>, p: (c: Cue) => Partial<Cue>, key: string) => change(t => e.patchCues(t, ids, p), key), [change])
  const select = useCallback((ids: ReadonlySet<string>) => {
    setSelected(ids)
    setSwapping(false)
  }, [])

  const remove = () => {
    change(t => e.removeCues(t, selected))
    select(new Set())
  }
  const duplicate = () => {
    const [next, made] = e.duplicateCues(timeline, selected, framesOf)
    change(() => next)
    select(new Set(made))
  }
  const toggleMute = () => {
    const mute = !picked.every(c => c.mute)
    patch(selected, () => ({ mute }), '')
  }
  const pick = (source: Source) => {
    if (swapping && one) {
      patch(new Set([one.id]), () => ({ source, offset: 0, dur: null }), '')
      setSwapping(false)
      if (!engine.playing) void engine.preview({ ...one, source, offset: 0, dur: null })
      return
    }
    const frame = Math.min(Math.round(engine.time * timeline.fps), timeline.frames - 1)
    const [next, cue] = e.addCue(timeline, source, frame, timeline.fps, framesOf)
    change(() => next)
    select(new Set([cue.id]))
    if (!engine.playing) void engine.preview(cue)
  }
  const step = (by: 1 | -1) => {
    const order = [...timeline.cues].sort((a, b) => a.frame - b.frame || a.lane - b.lane)
    const at = order.findIndex(c => selected.has(c.id))
    const here = engine.time * timeline.fps
    const next = at >= 0 ? order[at + by] : by > 0 ? order.find(c => c.frame >= here) : order.findLast(c => c.frame <= here)
    if (!next) return
    select(new Set([next.id]))
    document.querySelector(`[data-cue="${next.id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const nudge = (frames: number) => patch(selected, c => ({ frame: Math.min(timeline.frames - 1, Math.max(0, c.frame + frames)) }), 'nudge')
  const toggle = () => (engine.playing ? engine.pause() : void engine.play())

  const runExport = async () => {
    setExporting({ kind: 'running' })
    const etag = await flush()
    if (!etag) return setExporting({ kind: 'failed', message: 'your changes could not be saved, so nothing was exported.' })
    try {
      setExporting({ kind: 'done', file: await api.export(project.slug, etag) })
    } catch (x) {
      setExporting({ kind: 'failed', message: x instanceof Error ? x.message : String(x) })
    }
  }
  const toOriginal = async () => {
    try {
      const original = await api.original(project.slug)
      change(() => original)
      select(new Set())
    } catch (x) {
      setProblem(x instanceof Error ? x.message : String(x))
    }
  }
  const leave = async () => {
    engine.pause()
    if (await flush()) onClose()
  }

  const onKey = (k: KeyboardEvent) => {
    const target = k.target instanceof Element ? k.target : null
    if (typing(target) || help.current?.open || k.defaultPrevented) return
    const frame = 1 / timeline.fps
    const ctrl: Record<string, () => void> = { z: () => setHistory(k.shiftKey ? e.redo : e.undo), y: () => setHistory(e.redo) }
    const plain: Record<string, () => void> = {
      ' ': toggle,
      arrowleft: () => engine.seek(engine.time - (k.shiftKey ? 1 : frame)),
      arrowright: () => engine.seek(engine.time + (k.shiftKey ? 1 : frame)),
      home: () => engine.seek(0),
      end: () => engine.seek(engine.duration),
      '[': () => step(-1),
      ']': () => step(1),
      ',': () => nudge(-1),
      '.': () => nudge(1),
      escape: () => (swapping ? setSwapping(false) : select(new Set())),
      ...(picked.length > 0 && { d: duplicate, m: toggleMute, delete: remove, backspace: remove }),
    }
    const name = k.key.toLowerCase()
    // a control reached with the keyboard keeps its own keys; one that was only clicked does not
    if (name === ' ' && target?.matches('button:not(.cue):focus-visible, input:focus-visible')) return
    if (/^(arrow|home|end)/.test(name) && target?.closest('input, [role="listbox"], [role="tablist"], .lib-list')) return
    const run = (k.ctrlKey || k.metaKey ? ctrl : k.altKey ? {} : plain)[name]
    if (!run) return
    k.preventDefault()
    run()
  }
  const keys = useRef(onKey)
  useEffect(() => { keys.current = onKey })
  useEffect(() => {
    const f = (k: KeyboardEvent) => keys.current(k)
    addEventListener('keydown', f)
    return () => removeEventListener('keydown', f)
  }, [])

  return (
    <div className="ed">
      <header className="ed-bar">
        <button className="quiet" onClick={() => void leave()}>← Projects</button>
        <h1>{project.title}</h1>
        <span className="dim ed-save" role="status">
          {save.kind === 'saved' && 'All changes saved'}
          {save.kind === 'saving' && 'Saving…'}
          {save.kind === 'failed' && <span className="error">Not saved: {save.message} <button onClick={() => void flush()}>Try again</button></span>}
          {save.kind === 'conflict' && <span className="error">Changed somewhere else</span>}
        </span>
        <span className="ed-gap" />
        <button className="quiet" onClick={() => help.current?.showModal()}>Shortcuts</button>
        <button className="quiet" onClick={() => void toOriginal()} title="Puts every sound back as it was before the Studio. You can undo it.">Back to original sounds</button>
        <button className="primary" disabled={exporting.kind === 'running' || save.kind === 'conflict'} onClick={() => void runExport()}>{exporting.kind === 'running' ? 'Exporting…' : 'Export video'}</button>
      </header>

      <div className="ed-notes">
        {save.kind === 'conflict' && (
          <p role="alert" className="ed-note ed-warn">The sounds of this project were changed somewhere else, maybe by VoxelCut or another tab.
            <button onClick={onReload}>Load that version</button><button onClick={() => void keepMine()}>Keep mine</button></p>
        )}
        {project.sourceChanged && !noticed && (
          <p className="ed-note ed-warn">The original sound script was edited after you first opened this project here. Those edits are not in this timeline.
            <button onClick={() => setNoticed(true)}>OK</button></p>
        )}
        {timeline.voice.kind === 'lockedMix' && <p className="ed-note dim">The old sounds of this video cannot be split, so they stay as one track. New sounds go on top.</p>}
        {problem && <p role="alert" className="ed-note ed-warn">{problem} <button onClick={loadVoice}>Try again</button></p>}
        {exporting.kind === 'done' && (
          <p role="status" className="ed-note ed-good">Exported <strong>{exporting.file.name}</strong> ({exporting.file.megabytes} MB)
            <button onClick={() => void api.showExports(project.slug)}>Show in folder</button>
            <button className="quiet" onClick={() => setExporting({ kind: 'idle' })}>Close</button></p>
        )}
        {exporting.kind === 'failed' && <p role="alert" className="ed-note ed-warn">Export failed: {exporting.message}</p>}
      </div>

      <main className="ed-main">
        <aside className="ed-side" aria-label="Sound list"><SoundLibrary swapping={swapping && one ? soundName(one.source) : null} onPick={pick} onCancelSwap={() => setSwapping(false)} /></aside>
        <Player engine={engine} />
        <aside className="ed-side" aria-label="Selected sound">
          {one ? (
            <Inspector key={one.id} cue={one} fps={timeline.fps} seconds={engine.seconds(one)} error={engine.error(one)}
              onChange={p => patch(new Set([one.id]), () => p, `${one.id} ${Object.keys(p).join()}`)}
              onPreview={() => void engine.preview(one)} onSwap={() => setSwapping(true)} onDuplicate={duplicate} onDelete={remove} />
          ) : picked.length > 1 ? (
            <div className="ed-empty">
              <h2>{picked.length} sounds selected</h2>
              <p className="dim">Drag one of them to move them all.</p>
              <div className="ed-row">
                <button onClick={duplicate}>Duplicate</button>
                <button onClick={toggleMute}>{picked.every(c => c.mute) ? 'Unmute' : 'Mute'}</button>
                <button className="danger" onClick={remove}>Delete</button>
              </div>
            </div>
          ) : (
            <div className="ed-empty">
              <h2>No sound selected</h2>
              <p className="dim">Click a sound in the timeline to change it. To add one, move the playhead and press Add in the sound list.</p>
            </div>
          )}
        </aside>
      </main>

      <div className="ed-transport">
        <button onClick={toggle} className="ed-play" aria-label={engine.playing ? 'Pause' : 'Play'}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path fill="currentColor" d={engine.playing ? 'M2 1h4v12H2zM8 1h4v12H8z' : 'M2 1l11 6-11 6z'} /></svg>
        </button>
        <Clock engine={engine} />
        <button className="quiet" disabled={!history.past.length} onClick={() => setHistory(e.undo)}>Undo</button>
        <button className="quiet" disabled={!history.future.length} onClick={() => setHistory(e.redo)}>Redo</button>
        <button aria-pressed={snapping} onClick={() => setSnapping(s => !s)}>Snap</button>
        <span className="dim">{timeline.cues.length} {timeline.cues.length === 1 ? 'sound' : 'sounds'}{engine.pending > 0 && `, loading ${engine.pending}`}</span>
      </div>

      <TimelineView project={project} timeline={timeline} engine={engine} selected={selected} snapping={snapping} onSelect={select} onPatch={patch}
        onMuteVoice={() => change(t => ({ ...t, voice: { ...t.voice, mute: !t.voice.mute } }))} />

      <dialog ref={help} className="ed-help" aria-label="Shortcuts" onClick={x => { if (x.target === x.currentTarget) x.currentTarget.close() }}>
        <h2>Shortcuts</h2>
        <dl>{SHORTCUTS.map(([k, what]) => <div key={k}><dt className="num">{k}</dt><dd>{what}</dd></div>)}</dl>
        <button onClick={() => help.current?.close()}>Close</button>
      </dialog>
    </div>
  )
}

function Clock({ engine }: { engine: Engine }) {
  const out = useRef<HTMLSpanElement>(null)
  useEffect(() => engine.onTick(t => { out.current!.textContent = e.clock(t) }), [engine])
  return <span className="num ed-clock"><span ref={out} /> <span className="dim">/ {e.clock(engine.duration)}</span></span>
}
