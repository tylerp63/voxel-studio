import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from './api.ts'
import type { OpenProject, Timeline } from './types.ts'

export type SaveState = { kind: 'saved'; timeline: Timeline } | { kind: 'saving' } | { kind: 'conflict' } | { kind: 'failed'; message: string }

/** Saves shortly after each change. `flush` saves now and gives the tag of what is on disk, or null when it could not save. */
export function useAutosave(project: OpenProject, now: Timeline) {
  const [state, setState] = useState<SaveState>({ kind: 'saved', timeline: project.timeline })
  const latest = useRef(now)
  const saved = useRef<Timeline | null>(project.timeline)
  const etag = useRef(project.etag)
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  const flush = useCallback((): Promise<string | null> => {
    const run = queue.current.then(async () => {
      const t = latest.current
      if (t === saved.current) return etag.current
      setState({ kind: 'saving' })
      try {
        etag.current = (await api.save(project.slug, t, etag.current)).etag
        saved.current = t
        setState({ kind: 'saved', timeline: t })
        return etag.current
      } catch (e) {
        setState(e instanceof ApiError && e.status === 409 ? { kind: 'conflict' } : { kind: 'failed', message: e instanceof Error ? e.message : String(e) })
        return null
      }
    })
    queue.current = run
    return run
  }, [project.slug])

  useEffect(() => {
    latest.current = now
    if (now === saved.current) return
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
  const keepMine = useCallback(async () => {
    try {
      etag.current = (await api.open(project.slug)).etag
      saved.current = null
      await flush()
    } catch (e) {
      setState({ kind: 'failed', message: e instanceof Error ? e.message : String(e) })
    }
  }, [project.slug, flush])

  // a change that still waits for its save is not saved yet
  const shown: SaveState = state.kind === 'saved' && state.timeline !== now ? { kind: 'saving' } : state
  return { state: shown, flush, keepMine }
}
