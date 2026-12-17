/** Mirrors studio/cues.py. The server checks every field again on save. */
export type Source =
  | { kind: 'mc'; path: string }
  | { kind: 'el'; file: string; prompt: string }
  | { kind: 'clip'; file: string; label: string }
  | { kind: 'upload'; file: string; label: string }

/** Everything that changes how one sound is built. Same Shape, same audio. */
export interface Shape {
  source: Source
  /** 0.25 to 4. Higher is higher and shorter. */
  pitch: number
  /** Seconds skipped at the start of the sound. */
  offset: number
  /** Seconds. null plays the sound to its natural end; longer than the sound loops it, and offset is where in the loop it starts. */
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
  /** 0 to 1: how loud its loudest point is. A sound from an old sound.py can be higher. */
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
  /** null: the captions already in the picture stay. */
  captions: Captions | null
  takes: Take[]
  shots: Shot[]
  effects: Effect[]
  /** The finished video is these one after another. Everything above stays tied to the original video. */
  clips: Clip[]
}

export interface Word { w: string; s: number; e: number }

/** Seconds on the timeline. Later captions win where two overlap. */
export interface Caption {
  id: string
  s: number
  e: number
  text: string
  color: string
  /** Which words, from 0, take hotColor. */
  hot: number[]
  hotColor: string
}

/** Captions the Studio draws. They need the caption-free picture underneath. */
export interface Captions {
  /** Top of the text on the 1080x1920 frame. */
  y: number
  /** Screen pixels per Minecraft font pixel. */
  size: number
  items: Caption[]
}

/** One spoken line said again. */
export interface Take {
  line: number
  text: string
  file: string
  start: number
  end: number
  at: number
  clipStart: number
  clipEnd: number
  tempo: number
  gain: number
  words: Word[]
}

/** A shot rendered again. Frames of the finished video, end not included. */
export interface Shot {
  start: number
  end: number
  /** Rendered without captions. */
  clean: boolean
  file: string
}

/** Timeline frames, end not included. */
export interface Effect {
  id: string
  kind: 'zoom' | 'shake'
  start: number
  end: number
  amount: number
}

/** A part of the original video. Timeline frames, end not included. */
export interface Clip {
  id: string
  start: number
  end: number
  /** 0.5 to 3. */
  rate: number
  /** Above 0: a freeze frame. `start` stands still for this many timeline frames. */
  hold: number
  /** Seconds, from black and silence. */
  fadeIn: number
  fadeOut: number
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
  /** The originally recorded words, in seconds, each with its script line. */
  words: (Word & { line: number | null })[]
  /** The shots of the plan, in frames of the finished video. Empty when the plan no longer matches it. */
  shots: { start: number; end: number; text: string }[]
  /** What to start from when captions become editable. */
  captions: Captions
  hasClean: boolean
  /** sound.py was edited after the import. */
  sourceChanged: boolean
}

export interface Sounds {
  /** Paths such as "block/anvil/land.ogg". The first folder is the category. */
  mc: string[]
  /** File names of ElevenLabs effects already made, newest first. */
  el: string[]
  /** MP3 and WAV files added by hand, newest first. Shared by every video. */
  uploads: { file: string; label: string }[]
  canGenerate: boolean
}

/** One spoken line and the room a new version of it has. Seconds. */
export interface Line {
  line: number
  text: string
  s: number
  e: number
  start: number
  end: number
  room: number
  next: number
  takes: NewTake[]
}
/** over: seconds it still runs past its room. */
export interface NewTake { take: Take; over: number }
export interface Lines { why: string | null; lines: Line[] }

/** What a slow job is doing now. progress is 0 to 1, or null when it cannot be told. */
export interface Step { note: string; progress: number | null }

export interface ExportResult { name: string; path: string; megabytes: number }

export const DEFAULT_CUE: Omit<Cue, 'id' | 'frame' | 'lane' | 'source'> = {
  pitch: 1, offset: 0, dur: null, fadeIn: 0.003, fadeOut: 0.03, muffle: 0, level: 0.4, duck: 0.5, mute: false,
}

/** "block/anvil/land1.ogg" -> "anvil land1". */
export function soundName(s: Source): string {
  if (s.kind === 'el') return s.prompt || s.file.replace(/(-[0-9a-f]{6,})?\.mp3$/, '').replaceAll('-', ' ')
  if (s.kind === 'upload' || s.kind === 'clip') return s.label || s.file
  return s.path.replace(/\.ogg$/, '').split('/').slice(-2).join(' ').replaceAll('_', ' ')
}
