import { useCallback, useEffect, useState } from 'react'
import { api } from './api.ts'
import { Editor } from './Editor.tsx'
import { Batch } from './panels/Batch.tsx'
import { Channels } from './panels/Channels.tsx'
import { Plan } from './panels/Plan.tsx'
import { ProjectPicker } from './panels/ProjectPicker.tsx'
import type { OpenProject } from './types.ts'

const slugInUrl = () => {
  try { return decodeURIComponent(location.hash.slice(1)) } catch { return '' }
}

export function App() {
  const [opened, setOpened] = useState<{ project: OpenProject; nr: number } | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async (slug: string) => {
    const project = await api.open(slug)
    setOpened(o => ({ project, nr: (o?.nr ?? 0) + 1 }))
    history.replaceState(null, '', `#${encodeURIComponent(slug)}`)
  }, [])
  const open = useCallback(async (slug: string) => {
    setOpening(slug)
    setError(null)
    try {
      await load(slug)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      history.replaceState(null, '', '#')
    } finally {
      setOpening(null)
    }
  }, [load])

  useEffect(() => {
    if (slugInUrl()) void open(slugInUrl())
  }, [open])

  const close = () => {
    setOpened(null)
    history.replaceState(null, '', '#')
  }

  // the key makes a fresh editor, with its own undo history, for every opened copy
  if (opened) return <Editor key={opened.nr} project={opened.project} onClose={close} onReload={() => load(opened.project.slug)} />
  return (
    <main className="home">
      <header>
        <h1>Voxel Studio</h1>
        <p className="dim">Pick a short to change its sounds, captions, voice lines and pacing. Your originals are never changed.</p>
      </header>
      {error && <p role="alert" className="app-alert error">{error}</p>}
      <Channels />
      <Batch />
      <Plan />
      <ProjectPicker onOpen={slug => void open(slug)} opening={opening} />
    </main>
  )
}
