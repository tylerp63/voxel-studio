/** Mirrors studio/cues.py. The server checks every field again on save. */
export type Source =
  | { kind: 'mc'; path: string }
  | { kind: 'el'; file: string; prompt: string }
  | { kind: 'clip'; file: string; label: string }

/** Everything that changes how one sound is built. Same Shape, same audio. */
export interface Shape {
  source: Source
  /** 0.25 to 4. Higher is higher and shorter. */
  pitch: number
  /** Seconds skipped at the start of the sound. */
  offset: number
  /** Seconds. null plays the sound to its natural end; longer than the sound loops it. */
  dur: number | null
  fadeIn: number
  fadeOut: number
  /** 0 is clear, up to 400 is very dull. */
  muffle: number
}

export interface Cue extends Shape {
  id: string
  /** Start, in timeline frames (can be fractional). */
  frame: number
  /** 0 to 1: how loud its loudest point is. */
  level: number
  /** 0 to 1: volume kept while the voice speaks. 1 means it does not duck. */
  duck: number
  mute: boolean
  lane: number
}

export interface Voice {
  kind: 'voice' | 'lockedMix' | 'none'
  gain: number
  mute: boolean
}

export interface Timeline {
  version: 1
  fps: number
  frames: number
  voice: Voice
  cues: Cue[]
  importedFrom: string | null
}

export interface ProjectSummary {
  slug: string
  title: string
  hasVideo: boolean
  /** It has been opened in the Studio before. */
  opened: boolean
  /** false: the old sound cannot be split, so it stays as one locked track and new sounds go on top. */
  editable: boolean
  seconds: number | null
}

export interface OpenProject {
  slug: string
  title: string
  timeline: Timeline
  etag: string
  video: { width: number; height: number; fps: number; frames: number; seconds: number }
  /** Shot starts, in timeline frames. */
  cuts: number[]
  /** Spoken words, in seconds. */
  words: { w: string; s: number; e: number }[]
  /** sound.py was edited after the import. */
  sourceChanged: boolean
}

export interface Sounds {
  /** Paths such as "block/anvil/land.ogg". The first folder is the category. */
  mc: string[]
  /** File names of ElevenLabs effects already made, newest first. */
  el: string[]
  canGenerate: boolean
}

export interface ExportResult { name: string; path: string; megabytes: number }

export const DEFAULT_CUE: Omit<Cue, 'id' | 'frame' | 'lane' | 'source'> = {
  pitch: 1, offset: 0, dur: null, fadeIn: 0.003, fadeOut: 0.03, muffle: 0, level: 0.4, duck: 0.5, mute: false,
}

/** "block/anvil/land1.ogg" -> "anvil land1". */
export function soundName(s: Source): string {
  if (s.kind === 'el') return s.prompt || s.file.replace(/(-[0-9a-f]{6,})?\.mp3$/, '').replaceAll('-', ' ')
  if (s.kind === 'clip') return s.label || s.file
  return s.path.replace(/\.ogg$/, '').split('/').slice(-2).join(' ').replaceAll('_', ' ')
}
