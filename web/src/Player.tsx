import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api.ts'
import { captionAt } from './captions.ts'
import type { Engine, Spot } from './engine.ts'
import { transformAt } from './pacing.ts'
import type { Caption, Step, Timeline } from './types.ts'

/** Parts of a 1080x1920 picture that the app covers, in its pixels: [top, right, bottom, left]. Approximate: the apps change them. */
export const GUIDES = {
  shorts: { name: 'YouTube Shorts', edges: [288, 192, 672, 48] },
  reels: { name: 'Instagram Reels', edges: [269, 65, 672, 65] },
} as const
export type Guide = keyof typeof GUIDES | 'off'

const W = 1080
const H = 1920
const TEXT_CENTER = 505                 // studio/captions.py CENTER
const MARGIN = 22                       // studio/captions.py draw: empty space around the text
const PRELOAD = 4

/** The same picture for the same look, whatever its time: it is fetched once. */
const captionUrl = (c: Caption, size: number) =>
  `/api/caption.png?size=${size}&caption=${encodeURIComponent(JSON.stringify({ id: 'x', s: 0, e: 0, text: c.text, color: c.color, hot: c.hot, hotColor: c.hotColor }))}`

/** studio/captions.py pop: a caption jumps in over 0.14 seconds. */
function pop(t: number): number {
  const k = Math.min(1, Math.max(0, t / 0.14))
  return 0.7 + 0.3 * k + Math.sin(k * Math.PI) * 0.12
}

/** The picture. It is muted and follows the engine's clock. Zooms, shakes and captions are drawn on top of the preview film. */
export function Player({ engine, timeline, aspect, guide }: { engine: Engine; timeline: Timeline; aspect: number; guide: Guide }) {
  const video = useRef<HTMLVideoElement>(null)
  const caption = useRef<HTMLImageElement>(null)
  const dark = useRef<HTMLDivElement>(null)
  const [film, setFilm] = useState<{ url: string; key: string } | null>(null)
  const [failed, setFailed] = useState<{ key: string; message: string } | null>(null)
  const [step, setStep] = useState<Step | null>(null)
  const [attempt, setAttempt] = useState(0)

  const clean = timeline.captions !== null
  const key = useMemo(() => JSON.stringify([clean, timeline.shots.filter(s => s.clean === clean)]), [clean, timeline.shots])
  useEffect(() => {
    let gone = false
    const [wantClean, shots] = JSON.parse(key)
    setFailed(null)
    setStep(null)
    api.preview(engine.slug, wantClean, shots, s => { if (!gone) setStep(s) }).then(
      url => { if (!gone) setFilm({ url, key }) },
      (e: Error) => { if (!gone) setFailed({ key, message: e.message }) })
    return () => { gone = true }
  }, [engine, key, attempt])
  const url = film?.url ?? null

  useEffect(() => {
    const v = video.current
    if (!v || !url) return
    let wanted = 0
    let part = -1
    const settle = () => {
      if (v.paused && !v.seeking && Math.abs(v.currentTime - wanted) > 0.005) v.currentTime = wanted
    }
    const off = engine.onTick((_, playing, spot: Spot) => {
      wanted = Math.min(spot.second, (v.duration || Infinity) - 0.02)
      const jumped = part !== spot.index
      part = spot.index
      if (!playing || spot.part.hold) {
        if (!v.paused) v.pause()
        return settle()
      }
      const { rate } = spot.part
      const behind = (wanted - v.currentTime) / rate
      if (jumped ? Math.abs(behind) > 0.03 : !v.seeking && Math.abs(behind) > 0.15) v.currentTime = wanted
      else if (!v.seeking) v.playbackRate = rate * (Math.abs(behind) > 0.02 ? 1 + Math.max(-0.1, Math.min(0.1, behind)) : 1)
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

  useEffect(() => engine.onTick((_, __, { second, light }) => {
    video.current!.style.transform = transformAt(timeline, second, aspect)
    dark.current!.style.opacity = String(1 - light)
  }), [engine, timeline, aspect])

  useEffect(() => {
    const img = caption.current!
    const c = timeline.captions
    const fit = () => { img.style.width = `${(img.naturalWidth / W) * 100}%` }
    img.addEventListener('load', fit)
    let shown = ''
    const off = engine.onTick((_, playing, { second }) => {
      const now = c && captionAt(c, second)
      img.hidden = !now
      if (!now) return
      const src = captionUrl(now, c.size)
      if (src !== shown) {
        shown = src
        img.src = src
        for (const next of c.items.filter(x => x.s > now.s).slice(0, PRELOAD)) new Image().src = captionUrl(next, c.size)
      }
      img.style.scale = String(playing ? pop(second - now.s) : 1)      // standing still, the text is at its full size
    })
    return () => {
      off()
      img.removeEventListener('load', fit)
    }
  }, [engine, timeline.captions])

  const waiting = film?.key !== key && failed?.key !== key
  const percent = step?.progress == null ? '' : ` ${Math.round(step.progress * 100)}%`
  return (
    <div className="player">
      <div className="stage">
        <video ref={video} src={url ?? undefined} poster={api.posterUrl(engine.slug)} muted playsInline preload="auto" aria-label="Video preview" />
        <img ref={caption} className="stage-caption" alt="" hidden draggable={false}
          style={{ left: `${(TEXT_CENTER / W) * 100}%`, top: timeline.captions ? `${((timeline.captions.y - MARGIN) / H) * 100}%` : 0 }} />
        <div ref={dark} className="stage-dark" />
        {guide !== 'off' && <SafeZone edges={GUIDES[guide].edges} name={GUIDES[guide].name} />}
      </div>
      {waiting && <p className="player-note" role="status">{film ? 'Updating the picture.' : 'Preparing a light preview copy. You can already edit.'}{percent}</p>}
      {failed?.key === key && <p className="player-note" role="alert">The preview could not be made: {failed.message} <button onClick={() => setAttempt(a => a + 1)}>Try again</button></p>}
    </div>
  )
}

function SafeZone({ edges: [top, right, bottom, left], name }: { edges: readonly [number, number, number, number]; name: string }) {
  const x = (n: number) => `${(n / W) * 100}%`
  const y = (n: number) => `${(n / H) * 100}%`
  return (
    <div className="stage-safe" style={{ left: x(left), right: x(right), top: y(top), bottom: y(bottom) }}>
      <span>{name}, approximate</span>
    </div>
  )
}
