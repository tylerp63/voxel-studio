import { api } from './api.ts'
import { nextKept } from './pacing.ts'
import type { Cue, OpenProject, Shape, Timeline } from './types.ts'

const ENV_RATE = 100
const HEADROOM = 4
const FIRST_LOOK = 160
/** Wait this long after an edit before asking for sounds, so a drag asks once and not at every step. */
const SETTLE_MS = 80
/** Sounds kept for undo, next to the ones in use. */
const SPARE = 150

/** sfx.py's _soft_limit, so the preview is as loud as the export. */
export function softLimit(x: number): number {
  const a = Math.abs(x)
  return a <= 0.8 ? x : Math.sign(x) * (0.8 + 0.17 * Math.tanh((a - 0.8) / 0.17))
}

const shapeKey = (c: Shape) => JSON.stringify([c.source, c.pitch, c.offset, c.dur, c.fadeIn, c.fadeOut, c.muffle])

export function peaksOf(x: Float32Array, buckets: number): Float32Array {
  const out = new Float32Array(buckets)
  for (let i = 0; i < x.length; i++) {
    const b = Math.floor((i * buckets) / x.length)
    const a = Math.abs(x[i])
    if (a > out[b]) out[b] = a
  }
  return out
}

export interface Sound { buffer: AudioBuffer; peaks: Float32Array }
type Entry = { state: 'loading'; done: Promise<Sound | null> } | { state: 'ready'; sound: Sound } | { state: 'failed'; error: string }
interface Playing { source: AudioBufferSourceNode; gain: GainNode }

/**
 * Plays the timeline. The audio clock is the only clock: the video and the playhead follow `time`.
 * The server builds each sound with the exporter's code; here it only gets its volume, its ducking and the limiter.
 */
export class Engine {
  readonly slug: string
  readonly duration: number
  private ctx = new AudioContext({ sampleRate: 48000 })
  private timeline: Timeline
  private cache = new Map<string, Entry>()
  private base: Sound | null = null
  private speech = new Float32Array(0)

  private sfxBus: GainNode
  private voiceGain: GainNode
  private solo: GainNode
  private live = new Map<string, Playing>()
  private buses = new Map<number, GainNode>()
  private voice: AudioBufferSourceNode | null = null
  private soloSource: AudioBufferSourceNode | null = null
  private asked = 0
  private voiceAsked = 0
  private settle = 0

  playing = false
  private startedAt = 0
  private from = 0
  private raf = 0

  private version = 0
  private notifyTimer = 0
  private listeners = new Set<() => void>()
  private tickers = new Set<(time: number, playing: boolean) => void>()

  constructor(p: OpenProject) {
    this.slug = p.slug
    this.timeline = p.timeline
    this.duration = p.timeline.frames / p.timeline.fps
    const out = this.limiter(this.ctx.destination)
    this.sfxBus = this.limiter(out)
    this.voiceGain = new GainNode(this.ctx, { gain: p.timeline.voice.mute ? 0 : p.timeline.voice.gain })
    this.voiceGain.connect(out)
    this.solo = new GainNode(this.ctx)
    this.solo.connect(out)
    for (const c of p.timeline.cues) this.load(c)
  }

  /** Also after a line was said again: the server builds the new voice track. */
  async loadVoice(): Promise<void> {
    if (this.timeline.voice.kind === 'none') return
    const mine = ++this.voiceAsked                          // a slow older answer must not replace a newer one
    const [data, speech] = await Promise.all([api.base(this.slug), api.speech(this.slug)])
    if (mine !== this.voiceAsked) return
    const buffer = await this.ctx.decodeAudioData(data)
    if (mine !== this.voiceAsked) return
    this.base = { buffer, peaks: peaksOf(buffer.getChannelData(0), 6000) }
    this.speech = Float32Array.from(speech)
    this.restart()
    this.notify()
  }

  dispose(): void {
    this.voiceAsked++
    this.halt()
    this.stopSolo()
    clearTimeout(this.notifyTimer)
    clearTimeout(this.settle)
    this.listeners.clear()
    this.tickers.clear()
    void this.ctx.close()
  }

  // ---- what React reads
  subscribe = (f: () => void) => {
    this.listeners.add(f)
    return () => void this.listeners.delete(f)
  }
  getVersion = () => this.version

  onTick(f: (time: number, playing: boolean) => void): () => void {
    this.tickers.add(f)
    f(this.time, this.playing)
    return () => void this.tickers.delete(f)
  }

  get voicePeaks(): Sound | null { return this.base }
  sound(c: Shape): Sound | null {
    const e = this.cache.get(shapeKey(c))
    return e?.state === 'ready' ? e.sound : null
  }
  error(c: Shape): string | null {
    const e = this.cache.get(shapeKey(c))
    return e?.state === 'failed' ? e.error : null
  }
  seconds(c: Shape): number | null { return this.sound(c)?.buffer.duration ?? c.dur }
  get pending(): number { return this.timeline.cues.filter(c => this.cache.get(shapeKey(c))?.state === 'loading').length }

  get time(): number {
    if (!this.playing) return this.from
    const heard = this.ctx.currentTime - this.startedAt - (this.ctx.outputLatency || 0)
    return Math.min(this.duration, this.from + Math.max(0, heard))
  }

  // ---- transport
  async play(): Promise<void> {
    if (this.playing) return
    await this.ctx.resume()
    if (!this.playing && this.ctx.state !== 'closed') this.begin()
  }

  private begin(): void {
    this.stopSolo()
    this.from = nextKept(this.timeline, this.from)
    if (this.from >= this.duration - 0.01) this.from = nextKept(this.timeline, 0)
    this.playing = true
    this.startedAt = this.ctx.currentTime + 0.05
    this.startVoice()
    for (const c of this.timeline.cues) this.startCue(c)
    this.loop()
    this.notify()
  }

  pause(): void {
    if (!this.playing) return
    this.from = this.time
    this.halt()
    this.tick()
    this.notify()
  }

  seek(time: number): void {
    const was = this.playing
    if (was) this.halt()
    this.from = Math.min(this.duration, Math.max(0, time))
    this.tick()
    if (was) this.begin()
  }

  async preview(c: Cue): Promise<void> {
    this.pause()
    const asked = ++this.asked
    await this.ctx.resume()
    const sound = await this.load(c)
    if (!sound || this.playing || asked !== this.asked) return          // only the sound clicked last is heard
    this.stopSolo()
    this.solo.gain.value = c.level
    this.soloSource = new AudioBufferSourceNode(this.ctx, { buffer: sound.buffer })
    this.soloSource.connect(this.solo)
    this.soloSource.start()
  }

  /** Take an edited timeline. While playing, only the sounds that changed are touched. */
  update(next: Timeline): void {
    const before = this.timeline
    if (next === before) return
    this.timeline = next
    const old = new Map(before.cues.map(c => [c.id, c]))
    for (const c of next.cues) {
      const o = old.get(c.id)
      old.delete(c.id)
      if (o === c) continue
      if (!this.playing) continue
      const p = this.live.get(c.id)
      if (p && o && sameExceptLevel(o, c)) {
        p.gain.gain.setTargetAtTime(c.level, this.ctx.currentTime, 0.01)
      } else {
        this.stopCue(c.id)
        this.startCue(c)
      }
    }
    for (const id of old.keys()) this.stopCue(id)
    clearTimeout(this.settle)
    this.settle = window.setTimeout(() => this.loadMissing(), SETTLE_MS)
    if (before.voice !== next.voice) {
      this.voiceGain.gain.value = next.voice.mute ? 0 : next.voice.gain
      this.restart()                                      // muting the voice also stops the ducking
    }
  }

  // ---- inside
  private loadMissing(): void {
    const used = new Set(this.timeline.cues.map(shapeKey))
    for (const c of this.timeline.cues) if (!this.cache.has(shapeKey(c))) void this.load(c)
    let spare = this.cache.size - used.size - SPARE
    for (const [key, e] of this.cache) {                    // oldest first
      if (spare <= 0) break
      if (used.has(key) || e.state === 'loading') continue
      this.cache.delete(key)
      spare--
    }
  }

  private load(c: Shape): Promise<Sound | null> {
    const key = shapeKey(c)
    const known = this.cache.get(key)
    if (known?.state === 'ready') return Promise.resolve(known.sound)
    if (known?.state === 'loading') return known.done
    const done = api.cue(this.slug, c).then(b => this.ctx.decodeAudioData(b)).then(buffer => {
      const sound = { buffer, peaks: peaksOf(buffer.getChannelData(0), Math.min(FIRST_LOOK, Math.max(8, Math.round(buffer.duration * 60)))) }
      this.cache.set(key, { state: 'ready', sound })
      if (this.playing) for (const cue of this.timeline.cues) if (!this.live.has(cue.id) && shapeKey(cue) === key) this.startCue(cue)
      this.notify()
      return sound
    }, (e: unknown) => {
      this.cache.set(key, { state: 'failed', error: e instanceof Error ? e.message : 'This sound could not be loaded.' })
      this.notify()
      return null
    })
    this.cache.set(key, { state: 'loading', done })
    this.notify()
    return done
  }

  private limiter(to: AudioNode): GainNode {
    const n = 32769
    const curve = Float32Array.from({ length: n }, (_, i) => softLimit(((i / (n - 1)) * 2 - 1) * HEADROOM))
    const input = new GainNode(this.ctx, { gain: 1 / HEADROOM })
    input.connect(new WaveShaperNode(this.ctx, { curve })).connect(to)
    return input
  }

  /** Timeline second -> audio clock. */
  private when(t: number): number { return this.startedAt + t - this.from }

  private startVoice(): void {
    if (!this.base || this.from >= this.base.buffer.duration) return
    this.voice = new AudioBufferSourceNode(this.ctx, { buffer: this.base.buffer })
    this.voice.connect(this.voiceGain)
    this.voice.start(this.startedAt, this.from)
  }

  /** Sounds that duck by the same amount share one volume curve. */
  private bus(duck: number): GainNode {
    const known = this.buses.get(duck)
    if (known) return known
    const node = new GainNode(this.ctx)
    node.connect(this.sfxBus)
    this.buses.set(duck, node)
    if (duck < 1 && !this.timeline.voice.mute && this.speech.length) {
      const now = Math.max(this.ctx.currentTime, this.startedAt)
      const at = now - this.startedAt + this.from
      const points = this.speech.subarray(Math.floor(at * ENV_RATE))
      if (points.length > 1) node.gain.setValueCurveAtTime(points.map(e => 1 - (1 - duck) * e), now, (points.length - 1) / ENV_RATE)
    }
    return node
  }

  private startCue(c: Cue): void {
    const sound = this.sound(c)
    if (!sound || c.mute) return
    const begin = c.frame / this.timeline.fps
    const now = Math.max(this.ctx.currentTime, this.startedAt)
    const late = now - this.when(begin)
    if (late >= sound.buffer.duration || begin >= this.duration) return
    const source = new AudioBufferSourceNode(this.ctx, { buffer: sound.buffer })
    const gain = new GainNode(this.ctx, { gain: c.level })
    source.connect(gain).connect(this.bus(c.duck))
    source.start(Math.max(now, this.when(begin)), Math.max(0, late))
    this.live.set(c.id, { source, gain })
  }

  private stopCue(id: string): void {
    const p = this.live.get(id)
    if (!p) return
    p.source.stop()
    p.gain.disconnect()
    this.live.delete(id)
  }

  private stopSolo(): void {
    this.soloSource?.stop()
    this.soloSource = null
  }

  private halt(): void {
    cancelAnimationFrame(this.raf)
    this.playing = false
    this.voice?.stop()
    this.voice = null
    for (const id of [...this.live.keys()]) this.stopCue(id)
    for (const b of this.buses.values()) b.disconnect()
    this.buses.clear()
  }

  private restart(): void {
    if (this.playing) this.seek(this.time)
  }

  private loop = () => {
    const on = nextKept(this.timeline, this.time)
    if (on >= this.duration) return this.pause()
    if (on > this.time) return this.seek(on)                  // over a cut. The export joins it without the short gap heard here
    this.tick()
    this.raf = requestAnimationFrame(this.loop)
  }

  private tick(): void {
    const t = this.time
    for (const f of this.tickers) f(t, this.playing)
  }

  private notify(): void {
    if (this.notifyTimer) return
    this.notifyTimer = window.setTimeout(() => {
      this.notifyTimer = 0
      this.version++
      for (const f of this.listeners) f()
    }, 30)
  }
}

const sameExceptLevel = (a: Cue, b: Cue) =>
  shapeKey(a) === shapeKey(b) && a.frame === b.frame && a.duck === b.duck && a.mute === b.mute
