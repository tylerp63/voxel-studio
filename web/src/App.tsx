import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api.ts'
import { Editor } from './Editor.tsx'
import { Batch } from './panels/Batch.tsx'
import { ProjectPicker } from './panels/ProjectPicker.tsx'
import { StudioPanel } from './panels/StudioPanel.tsx'
import type { OpenProject } from './types.ts'

const slugInUrl = () => {
  try { return decodeURIComponent(location.hash.slice(1)) } catch { return '' }
}

type View = 'home' | 'styles' | 'characters'
type Mode = 'create' | 'edit' | 'effects'
const NAV: { id: View; label: string; icon: string }[] = [
  { id: 'home', label: 'Home', icon: '\u2302' },
  { id: 'styles', label: 'Styles', icon: '\u25A6' },
  { id: 'characters', label: 'Characters', icon: '\u263A' },
]

export function App() {
  const [view, setView] = useState<View>('home')
  const [mode, setMode] = useState<Mode>('create')
  const [opened, setOpened] = useState<{ project: OpenProject; nr: number } | null>(null)
  const [opening, setOpening] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [batchRefresh, setBatchRefresh] = useState(0)
  const flushRef = useRef((() => Promise.resolve()) as () => Promise<unknown>)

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

  const close = async () => {
    const flushed = await flushRef.current()
    if (flushed !== null) {
      setOpened(null)
      history.replaceState(null, '', '#')
      return true
    }
    return false
  }

  // the key makes a fresh editor, with its own undo history, for every opened copy
  return (
    <div className="shell">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">Voxel Studio</div>
        {NAV.map(n => (
          <button key={n.id} type="button" className="navitem" aria-current={!opened && view === n.id ? 'page' : undefined} onClick={() => { void close().then((ok) => { if (ok) setView(n.id) }) }}>
            <span aria-hidden="true">{n.icon}</span> {n.label}
          </button>
        ))}
        <p className="sidebar-note">Everything runs on this PC.</p>
      </nav>
      <main className={opened ? 'content editor-host' : 'content'}>
        {opened && <Editor key={opened.nr} project={opened.project} onClose={close} onReload={() => load(opened.project.slug)} flushRef={flushRef} />}
        {!opened && error && <p role="alert" className="app-alert error">{error}</p>}
        {!opened && view === 'home' && (
          <>
            <header className="page-head">
              <div className="tabs" role="tablist">
                {(['create', 'edit', 'effects'] as const).map(id => (
                  <button key={id} type="button" role="tab" className={mode === id ? 'tab on' : 'tab'} aria-selected={mode === id} onClick={() => setMode(id)}>
                    {id === 'create' ? 'Create video' : id === 'edit' ? 'Edit video' : 'Effects'}
                  </button>
                ))}
              </div>
            </header>
            {mode === 'edit'
              ? <ProjectPicker onOpen={slug => void open(slug)} opening={opening} />
              : <StudioPanel mode={mode} onEdit={() => setMode('edit')} onMade={() => setBatchRefresh(b => b + 1)} />}
            {mode === 'create' && <><h2 className="page-head">History</h2><Batch key={batchRefresh} part="grid" /><ProjectPicker onOpen={slug => void open(slug)} opening={opening} /></>}
          </>
        )}
        {!opened && view === 'styles' && <><header className="page-head"><h1>Styles</h1></header><Batch part="styles" /></>}
        {!opened && view === 'characters' && <><header className="page-head"><h1>Characters</h1></header><Batch part="characters" /></>}
      </main>
    </div>
  )
}