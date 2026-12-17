import type { ExportResult, OpenProject, ProjectSummary, Shape, Sounds, Source, Timeline } from './types.ts'

export class ApiError extends Error {
  status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

async function request(path: string, init?: RequestInit): Promise<Response> {
  let r: Response
  try {
    r = await fetch(path, init)
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e
    throw new ApiError('Voxel Studio is not running. Start it again with start.cmd.', 0)
  }
  if (!r.ok) {
    const body = await r.json().catch(() => null)
    throw new ApiError(typeof body?.error === 'string' ? body.error : `Something went wrong (${r.status}).`, r.status)
  }
  return r
}

const json = async <T>(path: string, init?: RequestInit): Promise<T> => (await request(path, init)).json()
const at = (slug: string) => `/api/projects/${encodeURIComponent(slug)}`

interface Job<T> { id: number; state: 'waiting' | 'running' | 'done' | 'failed'; result: T; error: string | null }

/** Start slow work and wait for it. */
async function job<T>(path: string, init: RequestInit = {}): Promise<T> {
  let j = await json<Job<T>>(path, { method: 'POST', ...init })
  while (j.state === 'waiting' || j.state === 'running') {
    await new Promise(r => setTimeout(r, 350))
    j = await json<Job<T>>(`/api/jobs/${j.id}`)
  }
  if (j.state === 'failed') throw new ApiError(j.error ?? 'It did not work.', 500)
  return j.result
}

export const api = {
  projects: () => json<ProjectSummary[]>('/api/projects'),
  open: (slug: string) => json<OpenProject>(`${at(slug)}/open`, { method: 'POST' }),
  original: (slug: string) => json<Timeline>(`${at(slug)}/original`),
  save: (slug: string, timeline: Timeline, etag: string) =>
    json<{ etag: string }>(`${at(slug)}/timeline`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': etag }, body: JSON.stringify(timeline) }),
  preview: (slug: string) => job<string>(`${at(slug)}/preview`),
  export: (slug: string, etag: string) => job<ExportResult>(`${at(slug)}/export`, { headers: { 'If-Match': etag } }),
  showExports: (slug: string) => json(`${at(slug)}/show-exports`, { method: 'POST' }),
  posterUrl: (slug: string) => `${at(slug)}/poster.jpg`,

  speech: (slug: string) => json<number[]>(`${at(slug)}/speech`),
  base: async (slug: string) => (await request(`${at(slug)}/base.wav`)).arrayBuffer(),
  cue: async (slug: string, s: Shape) => {
    const shape: Shape = { source: s.source, pitch: s.pitch, offset: s.offset, dur: s.dur, fadeIn: s.fadeIn, fadeOut: s.fadeOut, muffle: s.muffle }
    return (await request(`${at(slug)}/cue.wav?shape=${encodeURIComponent(JSON.stringify(shape))}`)).arrayBuffer()
  },

  sounds: () => json<Sounds>('/api/sounds'),
  /** The untouched sound file, for an <audio> preview. Clips have no library file. */
  soundUrl: (s: Source) => `/api/sounds/file?kind=${s.kind}&path=${encodeURIComponent(s.kind === 'mc' ? s.path : s.file)}`,
  /** Costs ElevenLabs credits. Only call it after the user pressed a button that says so. */
  generate: (prompt: string, seconds: number) =>
    job<Source>('/api/sounds/generate', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, seconds, confirmed: true }) }),
}
