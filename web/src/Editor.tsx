import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { api } from './api.ts'
import * as cap from './captions.ts'
import * as clip from './clips.ts'
import * as e from './edit.ts'
import './editor.css'
import { Engine } from './engine.ts'
import { applySuggestion } from './doctor.ts'
import type { Suggestion } from './doctor.ts'
import { addEffect, addShot, dropShots, removeEffect, trimPause, wordsNow } from './pacing.ts'
import type { Range } from './pacing.ts'
import { Progress } from './panels/Ask.tsx'
import { Captions } from './panels/Captions.tsx'
import { Clips } from './panels/Clips.tsx'

import { Doctor } from './panels/Doctor.tsx'
import { Inspector } from './panels/Inspector.tsx'
import { Shots } from './panels/Shots.tsx'
import type { PlanShot } from './panels/Shots.tsx'
import { SoundLibrary } from './panels/SoundLibrary.tsx'
import { Voice } from './panels/Voice.tsx'
import { GUIDES, Player } from './Player.tsx'
import type { Guide } from './Player.tsx'
import { TimelineView } from './TimelineView.tsx'
import { soundName } from './types.ts'
import type { Caption, Clip, Cue, ExportResult, Line, OpenProject, Source, Step, Take, Timeline } from './types.ts'
import { useAutosave } from './useAutosave.ts'
import { useTask } from './useTask.ts'

interface Problem { message: string; retry: () => void }
type Exporting = { kind: 'idle' } | { kind: 'running'; what: 'export' | 'test'; step: Step | null } | { kind: 'done'; file: ExportResult; of: Timeline } | { kind: 'failed'; message: string }

const TABS = [['sound', 'Sounds'], ['captions', 'Captions'], ['voice', 'Voice'], ['shots', 'Redo a shot'], ['clips', 'Trim and cut'], ['tips', 'Tips']] as const
type Tab = (typeof TABS)[number][0]
type Copied = { kind: 'clips'; clips: Clip[] } | { kind: 'sounds'; cues: Cue[] }
const NONE: ReadonlySet<string> = new Set()

interface Props {
  project: OpenProject
  onClose: () => void | Promise<void | boolean>
  onReload: () => Promise<void>
  flushRef?: { current: () => Promise<unknown> }
}

const SHORTCUTS = [
  ['Space', 'Play or pause'], ['← →', 'One frame (with Shift: one second)'], ['Home, End', 'Start, end'], ['↑ ↓', 'Previous or next cut'],
  ['Ctrl+K', 'Split at the playhead'], ['C, V', 'Razor (a click splits), normal mouse'], ['Q, W', 'Cut off the clip before or after the playhead'],
  ['F', 'Freeze frame'], ['I, O', 'Start or end of a part'], ['Ctrl+C, X, V', 'Copy, cut, paste clips or sounds'], ['Ctrl+A', 'Select all clips'], ['S', 'Snapping on or off'], ['[ ]', 'Previous or next sound'],
  [', .', 'Nudge the sound one frame'], ['D', 'Duplicate'], ['M', 'Mute'], ['Delete', 'Remove'], ['Ctrl+Z, Ctrl+Y', 'Undo, redo'],
  ['Ctrl+wheel', 'Zoom the timeline'], ['Ctrl+click', 'Select several'], ['Alt while dragging', 'No snapping'],
]

const typing = (t: Element | null) => t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && !['range', 'checkbox', 'button'].includes(t.type))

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

function Workspace({ project, engine, onClose, onReload, flushRef }: Props & { engine: Engine }) {
  const [history, setHistory] = useState(() => e.start(project.timeline))
  const timeline = history.now
  const [chosen, setSelected] = useState<ReadonlySet<string>>(new Set())
  const selected = useMemo<ReadonlySet<string>>(() => {               // undo can take a chosen sound away
    const here = timeline.cues.filter(c => chosen.has(c.id))
    return here.length === chosen.size ? chosen : new Set(here.map(c => c.id))
  }, [chosen, timeline.cues])
  const [chosenClips, setChosenClips] = useState<ReadonlySet<string>>(NONE)
  const pickedClips = useMemo(() => timeline.clips.filter(c => chosenClips.has(c.id)), [chosenClips, timeline.clips])
  const [copied, setCopied] = useState<Copied | null>(null)
  const [razor, setRazor] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const [swapping, setSwapping] = useState(false)
  const [soundsOpen, setSoundsOpen] = useState(false)
  const [snapping, setSnapping] = useState(true)
  const [tab, setTab] = useState<Tab>('sound')
  const [guide, setGuide] = useState<Guide>('off')
  const [hasClean, setHasClean] = useState(project.hasClean)
  const [openCaption, setOpenCaption] = useState<string | null>(null)
  const track = clip.trackOf(timeline)
  const total = Math.max(1, Math.round(track.seconds * timeline.fps))
  const [asked, setRange] = useState<Range>({ start: 0, end: Math.min(timeline.frames, Math.round(timeline.fps)) })
  const range: Range = { start: Math.min(asked.start, total), end: Math.min(asked.end, total) }
  const [testCopy, setTestCopy] = useState<string | null>(null)
  const task = useTask()
  const [exporting, setExporting] = useState<Exporting>({ kind: 'idle' })
  const [problem, setProblem] = useState<Problem | null>(null)
  const [noticed, setNoticed] = useState(false)
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set())
  const help = useRef<HTMLDialogElement>(null)
  const { state: save, flush, keepMine } = useAutosave(project, timeline)
  useSyncExternalStore(engine.subscribe, engine.getVersion)

  useEffect(() => {
    if (flushRef) flushRef.current = flush
    return () => {
      if (flushRef) flushRef.current = () => Promise.resolve(null)
    }
  }, [flush, flushRef])

  const words = useMemo(() => wordsNow({ words: project.words }, timeline), [project.words, timeline])
  const picked = timeline.cues.filter(c => selected.has(c.id))
  const one: Cue | null = picked.length === 1 ? picked[0] : null
  const framesOf = (c: Cue) => (engine.seconds(c) ?? 0.3) * timeline.fps

  useEffect(() => engine.update(timeline), [engine, timeline])
  /** Runs it, and offers to run it again when it fails. */
  const attempt = useCallback((what: string, work: () => Promise<void>) => {
    const go = () => {
      setProblem(null)
      work().catch((x: unknown) => setProblem({ message: `${what}: ${x instanceof Error ? x.message : String(x)}`, retry: go }))
    }
    go()
  }, [])
  const saved = save.kind === 'saved' ? save.timeline.takes : null
  const heard = useRef<{ engine: Engine; takes: Take[] } | null>(null)
  useEffect(() => {                                          // the server joins the saved takes into one voice track
    if (!saved || (heard.current?.engine === engine && heard.current.takes === saved)) return
    heard.current = { engine, takes: saved }
    attempt('The voice could not be loaded', () => engine.loadVoice())
  }, [attempt, engine, saved])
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
    setChosenClips(NONE)
    setSwapping(false)
  }, [])
  const selectClips = useCallback((ids: ReadonlySet<string>) => {
    select(NONE)
    setChosenClips(ids)
    if (ids.size) setTab('clips')
  }, [select])

  /** Chosen in the timeline or just added: its settings come up. */
  const pickSound = useCallback((ids: ReadonlySet<string>) => {
    select(ids)
    if (ids.size) setTab('sound')
  }, [select])
  const show = (second: number) => {
    engine.pause()
    engine.seek(second)
  }
  const showSource = (second: number) => show(track.near(second))

  const latest = useRef(timeline)
  useLayoutEffect(() => { latest.current = timeline })
  /** Applies an edit of the clips. seek: where the playhead goes then, in finished seconds. */
  const arrange = useCallback((f: (t: Timeline) => Timeline, seek?: (t: clip.Track) => number, key = ''): boolean => {
    const before = latest.current
    const { clips } = f(before)
    if (clips === before.clips) return false
    const next = { ...before, clips }
    const why = clip.refuse(next)
    setRefused(why)
    if (why) return false
    latest.current = next
    engine.update(next)
    if (seek) engine.seek(seek(clip.trackOf(next)))
    change(t => ({ ...t, clips }), key)
    return true
  }, [change, engine])
  const startOf = (id: string) => (t: clip.Track) => t.clips.find(c => c.clip.id === id)?.at ?? 0
  const endOf = (id: string) => (t: clip.Track) => {
    const c = t.clips.find(x => x.clip.id === id)
    return c ? c.at + c.len : 0
  }

  const split = useCallback((second: number) => { arrange(t => clip.splitAt(t, second)[0]) }, [arrange])
  const trimEdge = useCallback((id: string, side: 'start' | 'end', p: Partial<Clip>, key: string) => {
    arrange(t => clip.patchClips(t, new Set([id]), () => p), t => {
      const c = t.clips.find(x => x.clip.id === id)
      return c ? (side === 'start' ? c.at : c.at + c.len - 1 / 60) : 0           // the first or last picture of it
    }, key)
  }, [arrange])
  const moveClips = useCallback((ids: ReadonlySet<string>, index: number) => { arrange(t => clip.moveClips(t, ids, index)) }, [arrange])
  /** Cuts off what the clip under the playhead shows before it (start) or after it (end). */
  const trimTo = (side: 'start' | 'end') => {
    const { clip: c, at, len } = track.clips[track.clipAt(engine.time)]
    const by = engine.time - (side === 'start' ? at : at + len)
    if (Math.abs(by) * timeline.fps * c.rate < 0.5) return
    arrange(t => clip.patchClips(t, new Set([c.id]), () => clip.trimClip(t, c, side, by)), side === 'start' ? startOf(c.id) : endOf(c.id))
  }
  const freeze = () => {
    const [next, made] = clip.freezeAt(timeline, engine.time)
    engine.pause()
    if (arrange(() => next, startOf(made.id))) selectClips(new Set([made.id]))
  }
  const toCut = (by: 1 | -1) => {
    const cuts = [...track.clips.map(c => c.at), track.seconds]
    const near = 0.5 / timeline.fps
    const to = by > 0 ? cuts.find(x => x > engine.time + near) : cuts.findLast(x => x < engine.time - near)
    if (to !== undefined) engine.seek(to)
  }
  const rangeEdge = (side: 'start' | 'end') => {
    const second = Math.round(timeline.fps)
    const here = Math.round(engine.time * timeline.fps)
    if (side === 'start') {
      const start = Math.min(total - 1, here)
      setRange({ start, end: range.end > start ? range.end : Math.min(total, start + second) })
    } else {
      const end = Math.min(total, Math.max(1, here))
      setRange({ start: range.start < end ? range.start : Math.max(0, end - second), end })
    }
    setTab('clips')
  }
  const cutRange = () => {
    const from = range.start / timeline.fps
    if (arrange(t => clip.cutRange(t, from, range.end / timeline.fps), () => from)) setRange({ start: range.start, end: range.start })
  }

  const remove = () => {
    if (pickedClips.length) {
      if (arrange(t => clip.removeClips(t, chosenClips))) select(NONE)
      return
    }
    change(t => e.removeCues(t, selected))
    select(NONE)
  }
  const copy = () => setCopied(pickedClips.length ? { kind: 'clips', clips: pickedClips } : { kind: 'sounds', cues: picked })
  const paste = () => {
    if (copied?.kind === 'clips') {
      const [next, made] = clip.insertClips(timeline, copied.clips, engine.time)
      if (arrange(() => next, endOf(made[made.length - 1].id))) selectClips(new Set(made.map(c => c.id)))
    } else if (copied) {
      const [next, made] = e.pasteCues(timeline, copied.cues, clip.frameAt(timeline, engine.time), framesOf)
      change(() => next)
      pickSound(new Set(made))
    }
  }
  const duplicate = () => {
    if (pickedClips.length) {
      const [next, made] = clip.duplicateClips(timeline, chosenClips)
      if (arrange(() => next)) selectClips(new Set(made.map(c => c.id)))
      return
    }
    const [next, made] = e.duplicateCues(timeline, selected, framesOf)
    change(() => next)
    pickSound(new Set(made))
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
    const [next, cue] = e.addCue(timeline, source, clip.frameAt(timeline, engine.time), timeline.fps, framesOf)
    change(() => next)
    pickSound(new Set([cue.id]))
    if (!engine.playing) void engine.preview(cue)
  }
  const step = (by: 1 | -1) => {
    const order = timeline.cues.flatMap(c => {
      const at = track.heard(c, timeline.fps, engine.seconds(c) ?? 0.3)[0]?.at
      return at === undefined ? [] : { id: c.id, lane: c.lane, at }
    }).sort((a, b) => a.at - b.at || a.lane - b.lane)
    const at = order.findIndex(c => selected.has(c.id))
    const here = engine.time
    const next = at >= 0 ? order[at + by] : by > 0 ? order.find(c => c.at >= here) : order.findLast(c => c.at <= here)
    if (!next) return
    pickSound(new Set([next.id]))
    document.querySelector(`[data-cue="${next.id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  const nudge = (frames: number) => patch(selected, c => ({ frame: clip.nudged(timeline, c.frame, frames) }), 'nudge')
  const toggle = () => (engine.playing ? engine.pause() : void engine.play())

  const makeCaptionsEditable = () => task.run('captions', async () => {
    let t: Timeline = { ...timeline, captions: project.captions }
    if (timeline.takes.length) {
      const { lines } = await api.lines(project.slug)
      for (const [i, line] of lines.entries()) {
        const take = timeline.takes.find(x => x.line === line.line)
        if (take) t = cap.sayLine(t, line, lines[i + 1]?.start ?? Infinity, take, await api.lineCaptions(project.slug, take.words, cap.linePrefix(line.line)))
      }
    }
    change(now => ({ ...now, captions: t.captions }))
  })
  const openCaptionHere = (c: Caption) => {
    setTab('captions')
    setOpenCaption(c.id)
    showSource(c.s)
  }
  const addCaption = () => {
    const [next, id] = cap.addCaption(timeline, track.locate(engine.time).second)
    change(() => next)
    setOpenCaption(id)
  }
  const say = async (lines: Line[], line: Line, take: Take | null) => {
    const prefix = cap.linePrefix(line.line)
    const nextStart = lines[lines.indexOf(line) + 1]?.start ?? Infinity
    const items = take
      ? await api.lineCaptions(project.slug, take.words, prefix)
      : cap.originalCaptions(project.captions, line, nextStart)
    change(t => cap.sayLine(t, line, nextStart, take, t.captions && items))
  }
  const speak = (lines: Line[], line: Line, text: string, onMade: () => void) => task.run(`line ${line.line}`, async onStep => {
    const { take } = await api.speak(project.slug, line.line, text, onStep)
    onMade()
    await say(lines, line, take)
  })
  const renderShot = (s: PlanShot) => task.run(`shot ${s.start}`, async onStep => {
    const made = await api.renderShot(project.slug, s.start, s.end, timeline.captions !== null, onStep)
    change(t => addShot(t, made))
  })

  const runTest = async () => {
    engine.pause()
    const onStep = (step: Step) => setExporting({ kind: 'running', what: 'test', step })
    setExporting({ kind: 'running', what: 'test', step: null })
    const disk = await flush()
    if (!disk) return setExporting({ kind: 'failed', message: 'your changes could not be saved, so no test was made.' })
    try {
      const url = await api.check(project.slug, disk.etag, onStep)
      engine.pause()
      setTestCopy(url)
      setExporting({ kind: 'idle' })
    } catch (x) {
      setExporting({ kind: 'failed', message: x instanceof Error ? x.message : String(x) })
    }
  }
  const runExport = async () => {
    const onStep = (step: Step) => setExporting({ kind: 'running', what: 'export', step })
    setExporting({ kind: 'running', what: 'export', step: null })
    const disk = await flush()
    if (!disk) return setExporting({ kind: 'failed', message: 'your changes could not be saved, so nothing was exported.' })
    try {
      setExporting({ kind: 'done', file: await api.export(project.slug, disk.etag, onStep), of: disk.timeline })
    } catch (x) {
      setExporting({ kind: 'failed', message: x instanceof Error ? x.message : String(x) })
    }
  }
  const toOriginal = () => attempt('The original could not be loaded', async () => {
    const original = await api.original(project.slug)
    change(() => original)
    select(new Set())
  })
  const leave = async () => {
    engine.pause()
    if (await flush()) onClose()
  }

  const onKey = (k: KeyboardEvent) => {
    const target = k.target instanceof Element ? k.target : null
    const undoes = (k.ctrlKey || k.metaKey) && /^[zy]$/i.test(k.key) && target?.matches('[data-own-undo]')      // its own undo is lost with every redraw
    if ((typing(target) && !undoes) || document.querySelector('dialog[open]') || k.defaultPrevented) return
    const frame = 1 / timeline.fps
    const ctrl: Record<string, () => void> = {
      z: () => setHistory(k.shiftKey ? e.redo : e.undo), y: () => setHistory(e.redo),
      k: () => split(engine.time),
      a: () => selectClips(new Set(timeline.clips.map(c => c.id))),
      ...((picked.length > 0 || pickedClips.length > 0) && { c: copy, x: () => { copy(); remove() } }),
      ...(copied && { v: paste }),
    }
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
      arrowup: () => toCut(-1),
      arrowdown: () => toCut(1),
      c: () => setRazor(true),
      v: () => setRazor(false),
      s: () => setSnapping(x => !x),
      q: () => trimTo('start'),
      w: () => trimTo('end'),
      i: () => rangeEdge('start'),
      o: () => rangeEdge('end'),
      f: freeze,
      escape: () => (razor ? setRazor(false) : swapping ? setSwapping(false) : select(new Set())),
      ...((picked.length > 0 || pickedClips.length > 0) && { d: duplicate, delete: remove, backspace: remove }),
      ...(picked.length > 0 && { m: toggleMute }),
    }
    const name = k.key.toLowerCase()
    // a control reached with the keyboard keeps its own keys; one that was only clicked does not
    if (name === ' ' && target?.matches('button:not(.cue, .clip):focus-visible, input:focus-visible')) return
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
        <button className="quiet" onClick={toOriginal} title="Puts everything back as it was before the Studio. You can undo it.">Back to original</button>
        <button disabled={exporting.kind === 'running' || save.kind === 'conflict'} onClick={() => void runTest()} title="Makes a small copy with every change in it, to watch before you export">Quick test</button>
        <button className="primary" disabled={exporting.kind === 'running' || save.kind === 'conflict'} onClick={() => void runExport()}>Export video</button>
      </header>

      <div className="ed-notes">
        {save.kind === 'conflict' && (
          <p role="alert" className="ed-note ed-warn">This project was changed somewhere else, maybe by VoxelCut or another tab.
            <button onClick={() => attempt('That version could not be loaded', onReload)}>Load that version</button><button onClick={() => { setProblem(null); void keepMine() }}>Keep mine</button></p>
        )}
        {project.sourceChanged && !noticed && (
          <p className="ed-note ed-warn">The original sound script was edited after you first opened this project here. Those edits are not in this timeline.
            <button onClick={() => setNoticed(true)}>OK</button></p>
        )}
        {timeline.voice.kind === 'lockedMix' && <p className="ed-note dim">The old sounds of this video cannot be split, so they stay as one track. New sounds go on top.</p>}
        {problem && <p role="alert" className="ed-note ed-warn">{problem.message} <button onClick={problem.retry}>Try again</button></p>}
        {refused && <p role="alert" className="ed-note ed-warn">Nothing was changed. {refused} <button onClick={() => setRefused(null)}>OK</button></p>}
        {exporting.kind === 'running' && <div className="ed-note"><Progress step={exporting.step}>{exporting.what === 'test' ? 'Making the test copy' : 'Exporting'}</Progress></div>}
        {exporting.kind === 'done' && (
          <p role="status" className="ed-note ed-good">Exported <strong>{exporting.file.name}</strong> ({exporting.file.megabytes} MB).{exporting.of !== timeline && ' Changes you made after that are not in it.'}
            <button onClick={() => void api.showExports(project.slug)}>Show in folder</button>
            <button className="quiet" onClick={() => setExporting({ kind: 'idle' })}>Close</button></p>
        )}
        {exporting.kind === 'failed' && <p role="alert" className="ed-note ed-warn">It did not work: {exporting.message}</p>}
      </div>

      <main className={soundsOpen || swapping ? 'ed-main' : 'ed-main sounds-shut'}>
        <aside className={soundsOpen || swapping ? 'ed-side' : 'ed-side shut'} aria-label="Sound list"><SoundLibrary swapping={swapping && one ? soundName(one.source) : null} onPick={pick} onCancelSwap={() => setSwapping(false)} /></aside>
        <Player key={String(hasClean)} engine={engine} timeline={timeline} aspect={project.video.width / project.video.height} guide={guide} />
        <aside className="ed-side ed-tabbed" aria-label="Edit">
          <Tabs tab={tab} onTab={setTab} />
          <div className="ed-panel" role="tabpanel" aria-labelledby={`ed-tab-${tab}`}>
          {tab === 'captions' ? (
            <Captions timeline={timeline} hasClean={hasClean} task={task} open={openCaption}
              onOpen={c => { setOpenCaption(c?.id ?? null); if (c) showSource(c.s) }}
              onMakeClean={() => task.run('clean', async onStep => { await api.makeClean(project.slug, onStep); setHasClean(true) })}
              onTurnOn={makeCaptionsEditable} onTurnOff={() => change(t => ({ ...t, captions: null }))}
              onLook={p => change(t => (t.captions ? { ...t, captions: { ...t.captions, ...p } } : t), `captions ${Object.keys(p).join()}`)}
              onPatch={(id, p) => change(t => cap.patchCaption(t, id, p), `caption ${id} ${Object.keys(p).join()}`)}
              onSplit={(id, after) => change(t => cap.splitCaption(t, id, after))} onJoin={id => change(t => cap.joinCaption(t, id))}
              onRemove={id => change(t => cap.removeCaption(t, id))} onAdd={addCaption} />
          ) : tab === 'voice' ? (
            <Voice slug={project.slug} timeline={timeline} task={task} onShow={showSource} onSpeak={speak}
              onUse={(lines, line, take) => attempt('That recording could not be used', () => say(lines, line, take))} />
          ) : tab === 'shots' ? (
            <Shots project={project} timeline={timeline} engine={engine} task={task} onShow={s => showSource(s.start / project.video.fps)} onRender={renderShot}
              onOriginal={s => change(t => dropShots(t, s, t.captions !== null))} />
          ) : tab === 'clips' ? (
            <Clips timeline={timeline} words={words} chosen={pickedClips} range={range} canPaste={copied?.kind === 'clips'} onShow={show} actions={{
              copy, paste, duplicate, remove, rangeEdge, cutRange,
              patch: (p, key) => arrange(t => clip.patchClips(t, chosenClips, () => p), undefined, `clips ${key}`),
              rate: r => arrange(t => clip.setRate(t, chosenClips, r)),
              speedRange: r => arrange(t => clip.speedRange(t, range.start / timeline.fps, range.end / timeline.fps, r)),
              effect: (kind, amount) => change(t => addEffect(t, range, kind, amount)),
              trimPause: g => arrange(t => trimPause(t, g)),
              removeEffect: id => change(t => removeEffect(t, id)),
            }} />
          ) : tab === 'tips' ? (
            <Doctor
              timeline={timeline}
              words={words}
              hidden={dismissed}
              onDismiss={id => setDismissed(h => new Set(h).add(id))}
              onShow={(card: Suggestion) => {
                engine.pause()
                engine.seek(card.at)
                if (card.cueIds.length) select(new Set(card.cueIds))
              }}
              onApply={(card: Suggestion) => change(t => applySuggestion(t, card), `doctor ${card.id}`)}
            />
          ) : one ? (
            <Inspector key={one.id} where={clip.untouched(timeline) ? '' : ' in the original'} cue={one} fps={timeline.fps} seconds={engine.seconds(one)} error={engine.error(one)}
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
          </div>
        </aside>
      </main>

      <div className="ed-transport">
        <button onClick={toggle} className="ed-play" aria-label={engine.playing ? 'Pause' : 'Play'}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden><path fill="currentColor" d={engine.playing ? 'M2 1h4v12H2zM8 1h4v12H8z' : 'M2 1l11 6-11 6z'} /></svg>
        </button>
        <Clock engine={engine} seconds={track.seconds} />
        <button className="quiet" disabled={!history.past.length} onClick={() => setHistory(e.undo)}>Undo</button>
        <button className="quiet" disabled={!history.future.length} onClick={() => setHistory(e.redo)}>Redo</button>
        <span className="tl-tools">
          <button onClick={() => setSoundsOpen(v => !v)} aria-pressed={soundsOpen} title="Show or hide the sound list" aria-label="Show or hide the sound list">+</button>
        <button onClick={() => split(engine.time)} title="Split the clip at the playhead (Ctrl+K)" aria-label="Split">✂</button>
          <button aria-pressed={razor} onClick={() => setRazor(x => !x)} title="Click in the clips or the voice to split there (C)" aria-label="Razor">✦</button>
          <button onClick={freeze} title="The picture stands still here for a second (F)" aria-label="Freeze frame">▢</button>
          <button onClick={copy} disabled={picked.length === 0 && pickedClips.length === 0} title="Copy the selected clip or sound" aria-label="Copy">⧉</button>
          <button onClick={remove} disabled={picked.length === 0 && pickedClips.length === 0} title="Delete the selected clip or sound" aria-label="Delete">⌫</button>
        </span>
        <button aria-pressed={snapping} onClick={() => setSnapping(s => !s)}>Snap</button>
        <span className="dim">{timeline.cues.length} {timeline.cues.length === 1 ? 'sound' : 'sounds'}{engine.pending > 0 && `, loading ${engine.pending}`}</span>
        <span className="ed-gap" />
        <label className="ed-guide"><span className="dim">Guide</span>
          <select value={guide} onChange={x => setGuide(x.target.value as Guide)}>
            <option value="off">Off</option>
            {Object.entries(GUIDES).map(([id, g]) => <option key={id} value={id}>{g.name}</option>)}
          </select></label>
      </div>

      <TimelineView project={project} timeline={timeline} words={words} range={tab === 'clips' ? range : null} openCaption={tab === 'captions' ? openCaption : null} onCaption={openCaptionHere}
        engine={engine} selected={selected} chosenClips={chosenClips} snapping={snapping} razor={razor} onSelect={pickSound} onSelectClips={selectClips}
        onSplit={split} onMoveClips={moveClips} onTrimClip={trimEdge} onPatch={patch}
        onMuteVoice={() => change(t => ({ ...t, voice: { ...t.voice, mute: !t.voice.mute } }))} />

      <dialog ref={help} className="ed-help" aria-label="Shortcuts" onClick={x => { if (x.target === x.currentTarget) x.currentTarget.close() }}>
        <h2>Shortcuts</h2>
        <dl>{SHORTCUTS.map(([k, what]) => <div key={k}><dt className="num">{k}</dt><dd>{what}</dd></div>)}</dl>
        <button onClick={() => help.current?.close()}>Close</button>
      </dialog>
      {testCopy && <TestCopy url={testCopy} onClose={() => setTestCopy(null)} />}
    </div>
  )
}

function Clock({ engine, seconds }: { engine: Engine; seconds: number }) {
  const out = useRef<HTMLSpanElement>(null)
  useEffect(() => engine.onTick(t => { out.current!.textContent = e.clock(t) }), [engine])
  return <span className="num ed-clock"><span ref={out} /> <span className="dim">/ {e.clock(seconds)}</span></span>
}

function Tabs({ tab, onTab }: { tab: Tab; onTab: (t: Tab) => void }) {
  const onKey = (k: ReactKeyboardEvent<HTMLElement>) => {
    const by = k.key === 'ArrowRight' ? 1 : k.key === 'ArrowLeft' ? -1 : 0
    if (!by) return
    const next = TABS[(TABS.findIndex(([id]) => id === tab) + by + TABS.length) % TABS.length][0]
    onTab(next)
    document.getElementById(`ed-tab-${next}`)?.focus()
  }
  return (
    <div className="ed-tabs" role="tablist" aria-label="What to edit" onKeyDown={onKey}>
      {TABS.map(([id, name]) => (
        <button key={id} id={`ed-tab-${id}`} type="button" role="tab" className="lib-tab" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1} onClick={() => onTab(id)}>{name}</button>
      ))}
    </div>
  )
}

function TestCopy({ url, onClose }: { url: string; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (!box.current!.open) box.current!.showModal() }, [])
  return (
    <dialog ref={box} className="ed-help ed-test" aria-label="Quick test" onClose={onClose} onClick={x => { if (x.target === x.currentTarget) x.currentTarget.close() }}>
      <h2>Quick test</h2>
      <p className="dim">A small copy with every change in it. The export is sharper.</p>
      <video src={url} controls autoPlay />
      <button onClick={() => box.current?.close()}>Close</button>
    </dialog>
  )
}
