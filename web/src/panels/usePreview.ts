import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../api.ts'
import type { Source } from '../types.ts'

/** One shared Audio element. Only one preview plays at a time; it stops on unmount. */
export function usePreview() {
  const audio = useRef<HTMLAudioElement | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const a = new Audio()
    a.volume = 0.6
    const ended = () => setPlaying(null)
    const error = () => { setPlaying(null); setFailed(true) }
    a.addEventListener('ended', ended)
    a.addEventListener('error', error)
    audio.current = a
    return () => {
      a.removeEventListener('ended', ended)
      a.removeEventListener('error', error)
      a.pause()
      a.removeAttribute('src')
      a.load()
      audio.current = null
    }
  }, [])

  const play = useCallback((id: string, source: Source) => {
    const a = audio.current
    if (!a) return
    setFailed(false)
    setPlaying(id)
    a.src = api.soundUrl(source)
    a.currentTime = 0
    a.play().catch((e: unknown) => {
      if (e instanceof DOMException && e.name === 'AbortError') return
      setPlaying(null)
      setFailed(true)
    })
  }, [])

  const stop = useCallback(() => {
    audio.current?.pause()
    setPlaying(null)
  }, [])

  return { playing, failed, play, stop }
}
