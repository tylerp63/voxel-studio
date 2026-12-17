import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from './api.ts'
import type { OpenProject, Timeline } from './types.ts'

export type SaveState = { kind: 'saved'; timeline: Timeline } | { kind: 'saving' } | { kind: 'conflict' } | { kind: 'failed'; message: string }
/** What is on disk: its tag and its content. */
export interface OnDisk { etag: string; timeline: Timeline }

const text = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Saves shortly after each change. `flush` saves now, with changes made meanwhile, and gives what is on disk, or null when it could not save. */
export function useAutosave(project: OpenProject, now: Timeline) {
  const [state, setState] = useState<SaveState>({ kind: 'saved', timeline: project.timeline })
  const latest = useRef(now)
  const saved = useRef<Timeline | null>(project.timeline)
  const etag = useRef(project.etag)
  const conflict = useRef(false)
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  const inTurn = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const run = queue.current.then(work)
    queue.current = run
    return run
  }, [])

  const write = useCallback(async (): Promise<OnDisk | null> => {
    try {
      while (latest.current !== saved.current) {
        const t = latest.current
        setState({ kind: 'saving' })
        etag.current = (await api.save(project.slug, t, etag.current)).etag
        saved.current = t
        conflict.current = false
      }
    } catch (e) {
      conflict.current = e instanceof ApiError && e.status === 409
      setState(conflict.current ? { kind: 'conflict' } : { kind: 'failed', message: text(e) })
      return null
    }
    const timeline = latest.current
    if (!conflict.current) setState(s => (s.kind === 'saved' && s.timeline === timeline ? s : { kind: 'saved', timeline }))
    return { etag: etag.current, timeline }
  }, [project.slug])

  const flush = useCallback(() => inTurn(write), [inTurn, write])

  useEffect(() => {
    latest.current = now
    const timer = setTimeout(() => void flush(), 700)
    return () => clearTimeout(timer)
  }, [now, flush])

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (latest.current !== saved.current) e.preventDefault()
    }
    addEventListener('beforeunload', warn)
    return () => removeEventListener('beforeunload', warn)
  }, [])

  /** After a conflict: save over the other change. The server keeps a copy of it first. */
  const keepMine = useCallback(() => inTurn(async () => {
    if (!conflict.current) return                                  // a second click: the first one solved it
    try {
      etag.current = (await api.open(project.slug)).etag
    } catch (e) {
      return setState({ kind: 'failed', message: text(e) })
    }
    saved.current = null
    await write()
  }), [project.slug, inTurn, write])

  // a change that still waits for its save is not saved yet
  const shown: SaveState = state.kind === 'saved' && state.timeline !== now ? { kind: 'saving' } : state
  return { state: shown, flush, keepMine }
}
