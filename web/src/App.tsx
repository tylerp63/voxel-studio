import { useCallback, useEffect, useState } from 'react'
import { api } from './api.ts'
import { Editor } from './Editor.tsx'
import { ProjectPicker } from './panels/ProjectPicker.tsx'
import type { OpenProject } from './types.ts'

const slugInUrl = () => decodeURIComponent(location.hash.slice(1))

export function App() {
  const [project, setProject] = useState<OpenProject | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const open = useCallback(async (slug: string) => {
    setOpening(slug)
    setError(null)
    try {
      setProject(await api.open(slug))
      history.replaceState(null, '', `#${encodeURIComponent(slug)}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      history.replaceState(null, '', '#')
    } finally {
      setOpening(null)
    }
  }, [])

  useEffect(() => {
    if (slugInUrl()) void open(slugInUrl())
  }, [open])

  const close = () => {
    setProject(null)
    history.replaceState(null, '', '#')
  }

  // the key makes a fresh editor, with its own undo history, for every opened copy
  if (project) return <Editor key={`${project.slug} ${project.etag}`} project={project} onClose={close} onReload={() => void open(project.slug)} />
  return (
    <main className="home">
      <header>
        <h1>Voxel Studio</h1>
        <p className="dim">Pick a short to change its sounds. Your originals are never changed.</p>
      </header>
      {error && <p role="alert" className="app-alert error">{error}</p>}
      <ProjectPicker onOpen={slug => void open(slug)} opening={opening} />
    </main>
  )
}
