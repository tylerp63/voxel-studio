import type { Caption, ExportResult, Lines, NewTake, OpenProject, ProjectSummary, Shape, Shot, Sounds, Source, Step, Timeline, Word } from './types.ts'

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
    const answer = await r.json().catch(() => null)
    throw new ApiError(typeof answer?.error === 'string' ? answer.error : `Something went wrong (${r.status}).`, r.status)
  }
  return r
}

const json = async <T>(path: string, init?: RequestInit): Promise<T> => (await request(path, init)).json()
const at = (slug: string) => `/api/projects/${encodeURIComponent(slug)}`

interface Job<T> extends Step { id: number; state: 'waiting' | 'running' | 'done' | 'failed'; result: T; error: string | null }

/** Start slow work and wait for it. */
async function job<T>(path: string, init: RequestInit = {}, onStep?: (s: Step) => void): Promise<T> {
  let j = await json<Job<T>>(path, { method: 'POST', ...init })
  while (j.state === 'waiting' || j.state === 'running') {
    onStep?.(j.state === 'waiting' ? { note: 'Waiting for another task to finish', progress: null } : { note: j.note, progress: j.progress })
    await new Promise(r => setTimeout(r, 350))
    j = await json<Job<T>>(`/api/jobs/${j.id}`)
  }
  if (j.state === 'failed') throw new ApiError(j.error ?? 'It did not work.', 500)
  return j.result
}

const body = (x: unknown): RequestInit => ({ headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(x) })

export const api = {
  projects: () => json<ProjectSummary[]>('/api/projects'),
  open: (slug: string) => json<OpenProject>(`${at(slug)}/open`, { method: 'POST' }),
  original: (slug: string) => json<Timeline>(`${at(slug)}/original`),
  save: (slug: string, timeline: Timeline, etag: string) =>
    json<{ etag: string }>(`${at(slug)}/timeline`, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'If-Match': etag }, body: JSON.stringify(timeline) }),
  preview: (slug: string, clean: boolean, shots: Shot[], onStep?: (s: Step) => void) => job<string>(`${at(slug)}/preview`, body({ clean, shots }), onStep),
  export: (slug: string, etag: string, onStep: (s: Step) => void) => job<ExportResult>(`${at(slug)}/export`, { headers: { 'If-Match': etag } }, onStep),
  /** A small quick version of the export. Gives its address. */
  check: (slug: string, etag: string, onStep: (s: Step) => void) => job<string>(`${at(slug)}/check`, { headers: { 'If-Match': etag } }, onStep),
  showExports: (slug: string) => json(`${at(slug)}/show-exports`, { method: 'POST' }),
  /** Uses the graphics card. */
  renderShot: (slug: string, start: number, end: number, clean: boolean, onStep: (s: Step) => void) => job<Shot>(`${at(slug)}/shots/render`, body({ start, end, clean }), onStep),
  /** Uses the graphics card, for minutes. */
  makeClean: (slug: string, onStep: (s: Step) => void) => job<unknown>(`${at(slug)}/clean`, {}, onStep),
  lines: (slug: string) => json<Lines>(`${at(slug)}/lines`, { cache: 'no-store' }),
  /** Costs ElevenLabs credits. Only call it after the user pressed a button that says so. */
  speak: (slug: string, line: number, text: string, onStep: (s: Step) => void) => job<NewTake>(`${at(slug)}/lines/${line}/speak`, body({ text, confirmed: true }), onStep),
  lineCaptions: (slug: string, words: Word[], prefix: string) =>
    json<Caption[]>(`${at(slug)}/captions`, { method: 'POST', ...body({ words: words.map(({ w, s, e }) => ({ w, s, e })), prefix }) }),
  posterUrl: (slug: string) => `${at(slug)}/poster.jpg`,

  speech: (slug: string) => json<number[]>(`${at(slug)}/speech`),
  base: async (slug: string) => (await request(`${at(slug)}/base.wav`)).arrayBuffer(),
  cue: async (slug: string, s: Shape) => {
    const shape: Shape = { source: s.source, pitch: s.pitch, offset: s.offset, dur: s.dur, fadeIn: s.fadeIn, fadeOut: s.fadeOut, muffle: s.muffle }
    return (await request(`${at(slug)}/cue.wav?shape=${encodeURIComponent(JSON.stringify(shape))}`)).arrayBuffer()
  },

  sounds: () => json<Sounds>('/api/sounds', { cache: 'no-store' }),
  /** The untouched sound file, for an <audio> preview. Clips have no library file. */
  soundUrl: (s: Source) => `/api/sounds/file?kind=${s.kind}&path=${encodeURIComponent(s.kind === 'mc' ? s.path : s.file)}`,
  /** An MP3 or WAV the user already has. The same bytes are stored once and shared by every video. */
  upload: (file: File) =>
    json<Source>(`/api/sounds/upload?name=${encodeURIComponent(file.name)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    }),
  /** Costs ElevenLabs credits. Only call it after the user pressed a button that says so. */
  generate: (prompt: string, seconds: number) =>
    job<Source>('/api/sounds/generate', body({ prompt, seconds, confirmed: true })),

  channels: () => json<Channel[]>('/api/channels'),
  saveChannel: (c: Channel) => json<Channel>(`/api/channels/${c.id}`, { method: 'PUT', ...body({ name: c.name, topic: c.topic, voice: c.voice, look: c.look, hooks: c.hooks }) }),
  useSavedSignIn: (id: string) => json<Channel>(`/api/channels/${id}/use-saved`, { method: 'POST' }),
  signIn: (id: string, onStep: (s: Step) => void) => job<string>(`/api/channels/${id}/sign-in`, {}, onStep),
  youtubePreview: (slug: string, account: string, title: string) =>
    json<{ file: string; kind: 'export' | 'original'; warning: string | null; signedIn: boolean }>(`${at(slug)}/youtube?account=${encodeURIComponent(account)}&title=${encodeURIComponent(title)}`),
  /** Uploads a private draft. Only call it after the user pressed the button that says so. */
  youtube: (slug: string, account: string, title: string, onStep: (s: Step) => void) =>
    job<{ link: string; file: string; kind: string; warning: string | null }>(`${at(slug)}/youtube`, body({ account, title, confirmed: true }), onStep),

  ideas: () => json<Idea[]>('/api/ideas'),
  addIdea: (line: string, channel: string) => json<Idea>('/api/ideas', { method: 'POST', ...body({ line, channel }) }),
  saveIdea: (idea: Idea) => json<Idea>(`/api/ideas/${encodeURIComponent(idea.id)}`, { method: 'PUT', ...body({ line: idea.line, channel: idea.channel, day: idea.day, note: idea.note }) }),
  removeIdea: (id: string) => json<{ ok: boolean }>(`/api/ideas/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  queue: () => json<QueueJob[]>('/api/jobs'),

  tiktokSignIn: (id: string, onStep: (s: Step) => void) => job<string>(`/api/channels/${id}/tiktok-sign-in`, {}, onStep),
  tiktokPreview: (slug: string, account: string, title: string) =>
    json<{ file: string; kind: 'export' | 'original'; warning: string | null; signedIn: boolean }>(`${at(slug)}/tiktok?account=${encodeURIComponent(account)}&title=${encodeURIComponent(title)}`),
  /** Sends an inbox draft. Only call it after the user pressed the button that says so. */
  tiktok: (slug: string, account: string, title: string, onStep: (s: Step) => void) =>
    job<{ publishId: string; file: string; kind: string; warning: string | null; note: string }>(`${at(slug)}/tiktok`, body({ account, title, confirmed: true }), onStep),
}

export interface Idea {
  id: string
  line: string
  channel: string
  day: string | null
  note: string
  warning: string | null
}

export interface QueueJob {
  id: number
  name: string
  state: 'waiting' | 'running' | 'done' | 'failed'
  note: string
  progress: number | null
  error: string | null
}

export interface Channel {
  id: string
  name: string
  topic: string
  voice: string
  look: string
  hooks: string[]
  sent: string[]
  signedIn: boolean
  savedSignIn: boolean
  canSignIn: boolean
  tiktokSignedIn: boolean
  tiktokCanSignIn: boolean
}
