const SIZE = 1440                    // 30 ms at 48 kHz: longer than one wave of a deep voice
const HOP = SIZE / 2
const REACH = 480

/** Speech at another speed and the same pitch, for the live preview. The export uses ffmpeg's atempo.
 *  Short overlapping pieces are laid closer together or further apart, each moved a little so that the waves line up. */
export function stretch(x: Float32Array, rate: number): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.max(1, Math.round(x.length / rate)))
  let from = 0
  for (let at = 0; at < out.length; at += HOP) {
    const aim = Math.round(at * rate)
    if (at) {
      const goesOn = from + HOP                             // what would follow if nothing was skipped
      let best = -Infinity
      for (let s = Math.max(0, aim - REACH); s <= aim + REACH; s += 4) {
        let like = 0
        for (let i = 0; i < HOP; i += 8) like += (x[s + i] ?? 0) * (x[goesOn + i] ?? 0)
        if (like > best) [best, from] = [like, s]
      }
    }
    for (let i = 0; i < SIZE && at + i < out.length; i++) {
      const part = x[from + i] ?? 0
      out[at + i] += part * (i < HOP ? (at ? i / HOP : 1) : (SIZE - i) / HOP)
    }
  }
  return out
}
