"""Cuts and speed changes: from a second on the timeline to a second in the finished video."""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

FPS = 60   # of the finished video. Every part fills whole frames of it, so picture and sound never drift apart


@dataclass(frozen=True)
class Part:
    a: float           # timeline seconds
    b: float
    at: int            # first frame in the finished video
    frames: int        # 0: taken out
    rate: float


class Clock:
    def __init__(self, t, fps: float = FPS):
        self.fps = fps
        self.seconds_in = t.frames / t.fps
        cuts, here, self.parts = sorted(t.pace, key=lambda x: x.start), 0, []
        for x in cuts:
            self._add(here / t.fps, x.start / t.fps, 1)
            self._add(x.start / t.fps, x.end / t.fps, x.rate)
            here = x.end
        self._add(here / t.fps, self.seconds_in, 1)
        self.frames = sum(p.frames for p in self.parts)
        self.seconds_out = self.frames / fps if t.pace else self.seconds_in

    def _add(self, a: float, b: float, rate: float) -> None:
        if b > a:
            at = self.parts[-1].at + self.parts[-1].frames if self.parts else 0
            self.parts.append(Part(a, b, at, max(1, round((b - a) / rate * self.fps)) if rate else 0, rate))

    def out(self, second: float) -> float:
        """Where this moment lands. Inside a part that is gone: where the cut is."""
        p = next((p for p in self.parts if second < p.b), self.parts[-1])
        return (p.at + p.frames * min(1, max(0, (second - p.a) / (p.b - p.a)))) / self.fps

    def next_kept(self, second: float) -> float:
        for p in self.parts:
            if second < p.b and p.frames:
                return max(second, p.a)
        return self.seconds_in

    def audio(self, x: np.ndarray, sr: int, tempo) -> np.ndarray:
        """A track that is cut and sped up with the picture, at the same pitch, without clicks at the joins."""
        x = np.pad(x, (0, max(0, round(self.seconds_in * sr) - len(x))))
        out = np.zeros(round(self.frames / self.fps * sr))
        for i, p in enumerate(self.parts):
            if not p.frames:
                continue
            y = tempo(x[round(p.a * sr):round(p.b * sr)], p.rate).copy()
            a, n = round(p.at / self.fps * sr), round(p.frames / self.fps * sr)
            y = np.pad(y, (0, max(0, n - len(y))))[:n]
            k = min(sr // 200, len(y) // 2)
            if i:
                y[:k] *= np.linspace(0, 1, k)
            if i < len(self.parts) - 1:
                y[len(y) - k:] *= np.linspace(1, 0, k)
            out[a:a + n] = y[:len(out) - a]
        return out

    def filters(self) -> list[str]:
        """ffmpeg filters that do the same to the picture."""
        if all(p.rate == 1 for p in self.parts):
            return []
        keep, pts = [], []
        for p in self.parts:
            if p.frames:
                # a quarter of a frame of slack: the comparison must not depend on rounding. One flat sum: ffmpeg refuses deep nesting
                when = f"between({{}},{p.a - .004:.6f},{p.b - .004:.6f})"
                keep.append(when.format("t"))
                pts.append(f"{when.format('T')}*({p.at / self.fps:.9f}+(T-{p.a:.9f})*{p.frames / self.fps / (p.b - p.a):.9f})")
        return [f"select='{'+'.join(keep)}'", f"setpts='({'+'.join(pts)})/TB'", f"fps={self.fps:g}:round=near", "tpad=stop_mode=clone:stop_duration=1"]
