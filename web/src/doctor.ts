/** Local edit checks. Nothing here spends credits or re-renders the picture. */
import { trackOf } from './clips.ts'
import { patchCues, removeCues } from './edit.ts'
import { pauses, spoken } from './pacing.ts'
import type { Cue, Source, Timeline, Word } from './types.ts'

export type Apply =
  | { kind: 'drop'; ids: string[] }
  | { kind: 'move'; id: string; frame: number }

export interface Suggestion {
  id: string
  /** Where Show me puts the playhead, in seconds of the finished video. */
  at: number
  title: string
  detail: string
  /** Set only when the fix is exact. */
  apply: Apply | null
  cueIds: string[]
}

const HOOK = 2
const PILE = 5
const PILE_WINDOW = 0.12
const GAP = 0.7
const CRAMP = 1.05

function sourceKey(s: Source): string {
  if (s.kind === 'mc') return `mc:${s.path}`
  if (s.kind === 'el') return `el:${s.file}`
  if (s.kind === 'upload') return `up:${s.file}`
  return `clip:${s.file}`
}

/** Timestamped cards for this timeline. The same timeline always gives the same cards. */
export function suggest(timeline: Timeline, words: Word[]): Suggestion[] {
  const { fps, frames } = timeline
  const live = timeline.cues.filter(c => !c.mute)
  const cards: Suggestion[] = []                        // at: original seconds, until the pauses
  const track = trackOf(timeline)

  if (!live.some(c => (track.place(c.frame / fps) ?? HOOK) < HOOK)) {
    const locked = timeline.voice.kind === 'lockedMix'
    cards.push({
      id: 'quiet-open',
      at: 0,
      title: 'The first two seconds are quiet',
      detail: locked
        ? 'No new sound starts before two seconds. The old mix may already have sound. A short usually wants something right at the start.'
        : 'No sound starts before two seconds. A short usually wants something right at the start. Add one from the library.',
      apply: null,
      cueIds: [],
    })
  }

  const starts = live.map(c => ({ id: c.id, t: c.frame / fps })).sort((a, b) => a.t - b.t || a.id.localeCompare(b.id))
  let i = 0
  let piles = 0
  while (i < starts.length && piles < 3) {
    let j = i + 1
    while (j < starts.length && starts[j].t - starts[i].t <= PILE_WINDOW) j++
    if (j - i >= PILE) {
      const group = starts.slice(i, j)
      cards.push({
        id: `pile:${starts[i].t.toFixed(2)}`,
        at: starts[i].t,
        title: `${group.length} sounds start together`,
        detail: 'That many sounds at one moment can turn into a smear. Listen, then mute or move the ones you do not need.',
        apply: null,
        cueIds: group.map(g => g.id),
      })
      piles++
      i = j
    } else {
      i++
    }
  }

  const groups = new Map<string, Cue[]>()
  for (const c of live) {
    const key = [sourceKey(c.source), c.frame.toFixed(3), c.pitch, c.offset, String(c.dur), c.level].join('|')
    const list = groups.get(key)
    if (list) list.push(c)
    else groups.set(key, [c])
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const extra = group.slice(1)
    const name = group[0].source.kind === 'mc' ? group[0].source.path.split('/').pop() : group[0].id
    cards.push({
      id: `dup:${group[0].id}`,
      at: group[0].frame / fps,
      title: 'The same sound is stacked on itself',
      detail: `${group.length} copies start together${name ? ` (${name})` : ''}. Applying keeps the first copy and removes the rest, so this moment gets quieter.`,
      apply: { kind: 'drop', ids: extra.map(c => c.id) },
      cueIds: group.map(c => c.id),
    })
  }

  for (const c of timeline.cues) {
    if (c.frame < frames) continue
    cards.push({
      id: `past:${c.id}`,
      at: Math.max(0, (frames - 1) / fps),
      title: 'A sound starts after the video ends',
      detail: 'Applying moves it to the last frame of the video.',
      apply: { kind: 'move', id: c.id, frame: Math.max(0, frames - 1) },
      cueIds: [c.id],
    })
  }

  const said = spoken(words)
  let cramped = 0
  for (let n = 0; n + 3 < said.length && cramped < 4;) {
    const span = said[n + 3].e - said[n].s
    if (span > 0 && span < CRAMP) {
      const chunk = said.slice(n, n + 4)
      cards.push({
        id: `cramp:${said[n].s.toFixed(2)}`,
        at: said[n].s,
        title: 'Four words land in about a second',
        detail: `“${chunk.map(w => w.w).join(' ')}” is quick to read. In the Captions tab you can join or shorten captions.`,
        apply: null,
        cueIds: [],
      })
      cramped++
      n += 4
    } else {
      n++
    }
  }

  // nothing to say about a part that is taken out
  const shown = cards.flatMap(c => {
    const at = c.id === 'quiet-open' ? 0 : track.place(c.at)
    return at === null ? [] : [{ ...c, at }]
  })

  const gaps = pauses(timeline, words, GAP).sort((a, b) => b.len - a.len)
  for (const gap of gaps.slice(0, 4).sort((a, b) => a.at - b.at)) {
    shown.push({
      id: `gap:${gap.at.toFixed(2)}`,
      at: gap.at,
      title: 'A long pause in the voice',
      detail: `No word for ${gap.len.toFixed(1)} seconds. You can trim it in the Clips tab.`,
      apply: null,
      cueIds: [],
    })
  }

  return shown
}

export function applySuggestion(timeline: Timeline, suggestion: Suggestion): Timeline {
  const change = suggestion.apply
  if (!change) return timeline
  if (change.kind === 'drop') return removeCues(timeline, new Set(change.ids))
  return patchCues(timeline, new Set([change.id]), () => ({ frame: change.frame }))
}

/** 83.4 -> "1:23.4". */
export function clockLabel(seconds: number): string {
  const s = Math.max(0, seconds)
  const m = Math.floor(s / 60)
  const rest = (s - m * 60).toFixed(1).padStart(4, '0')
  return `${m}:${rest}`
}
