import { useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import type { Engine } from './engine.ts'

/** The picture. It is muted and follows the engine's clock. */
export function Player({ engine }: { engine: Engine }) {
  const video = useRef<HTMLVideoElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let gone = false
    setError(null)
    api.preview(engine.slug).then(u => { if (!gone) setUrl(u) }, (e: Error) => { if (!gone) setError(e.message) })
    return () => { gone = true }
  }, [engine, attempt])

  useEffect(() => {
    const v = video.current
    if (!v || !url) return
    let wanted = engine.time
    const settle = () => {
      if (v.paused && !v.seeking && Math.abs(v.currentTime - wanted) > 0.005) v.currentTime = wanted
    }
    const off = engine.onTick((t, playing) => {
      wanted = Math.min(t, (v.duration || Infinity) - 0.02)
      if (!playing) {
        if (!v.paused) v.pause()
        return settle()
      }
      if (v.seeking) return
      const behind = t - v.currentTime
      if (Math.abs(behind) > 0.15) v.currentTime = t
      else v.playbackRate = Math.abs(behind) > 0.02 ? 1 + Math.max(-0.1, Math.min(0.1, behind)) : 1
      if (v.paused) v.play().catch(() => {})
    })
    v.addEventListener('seeked', settle)
    v.addEventListener('loadeddata', settle)
    return () => {
      off()
      v.removeEventListener('seeked', settle)
      v.removeEventListener('loadeddata', settle)
    }
  }, [engine, url])

  return (
    <div className="player">
      <video ref={video} src={url ?? undefined} poster={api.posterUrl(engine.slug)} muted playsInline preload="auto" aria-label="Video preview" />
      {!url && !error && <p className="player-note" role="status">Preparing a light preview copy. You can already edit sounds.</p>}
      {error && <p className="player-note" role="alert">The preview could not be made: {error} <button onClick={() => setAttempt(a => a + 1)}>Try again</button></p>}
    </div>
  )
}
