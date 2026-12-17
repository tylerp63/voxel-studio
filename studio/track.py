"""The clips in their order: from a second of the original video to a second in the finished one, and back."""
from __future__ import annotations

from dataclasses import dataclass, replace

import numpy as np

FPS = 60   # of the finished video. Every part fills whole frames of it, so picture and sound never drift apart


@dataclass(frozen=True)
class Part:
    """A stretch that plays without a jump. Clips that only were split are one part."""
    a: float           # original seconds. A freeze frame takes none, so there a == b
    b: float
    first: int         # frames of the original video, last not included
    last: int
    at: int            # first frame in the finished video
    frames: int
    rate: float
    hold: bool

    def out(self, second: float) -> float:
        done = (second - self.a) / (self.b - self.a) if self.b > self.a else float(second >= self.a)
        return self.at + self.frames * min(1, max(0, done))


class Run:
    """Parts after each other that only go forward in the original. A sound carries on over the cuts inside it."""
    def __init__(self, parts: list[Part], fps: float):
        self.parts, self.fps = parts, fps
        self.b = parts[-1].b
        self.at, self.frames = parts[0].at, parts[-1].at + parts[-1].frames - parts[0].at

    def out(self, second: float) -> float:
        """Where this moment lands, in finished seconds. Inside a part that is gone: where the cut is."""
        return next((p for p in self.parts if second < p.b), self.parts[-1]).out(second) / self.fps

    def start(self, second: float) -> tuple[float, float] | None:
        """The first moment from here on that is shown, and when. A sound right at a freeze frame starts as the picture stops."""
        for p in self.parts:
            if second < p.b or p.hold and abs(second - p.a) < 1e-6:
                first = max(second, p.a)
                return first, (p.at if p.hold else p.out(first)) / self.fps
        return None

    def sources(self) -> list[int]:
        """For each finished frame, the original frame it shows."""
        return [p.first + k * (p.last - p.first) // p.frames for p in self.parts for k in range(p.frames)]


class Track:
    def __init__(self, t, fps: float = FPS, total: int | None = None):
        """total: frames of the original video. An untouched video keeps exactly those."""
        self.fps, self.parts, self.fades, at = fps, [], [], 0
        for c in [t.clips[0].model_copy(update={"end": t.frames})] if t.plain else t.clips:
            first = round(c.start / t.fps * fps)
            last = first + 1 if c.hold else max(first + 1, round(c.end / t.fps * fps))
            if total:
                first, last = min(first, total - 1), min(last, total)
            frames = total if total and t.plain else max(1, int(c.length / t.fps * fps + 0.5))
            p = Part(c.start / t.fps, (c.start if c.hold else c.end) / t.fps, first, last, at, frames, c.rate, c.hold > 0)
            fade_in = min(frames, round(c.fadeIn * fps))
            fade_out = min(frames - fade_in, round(c.fadeOut * fps))
            self.fades += [x for x in (("in", at, fade_in), ("out", at + frames - fade_out, fade_out)) if x[2]]
            before = self.parts[-1] if self.parts else None
            if before and not p.hold and not before.hold and before.last == p.first and before.rate == p.rate:
                self.parts[-1] = replace(before, b=p.b, last=p.last, frames=before.frames + frames)
            else:
                self.parts.append(p)
            at += frames
        self.frames = at
        self.seconds_out = t.frames / t.fps if t.plain else at / fps
        runs: list[list[Part]] = []
        for p in self.parts:
            if runs and p.first >= runs[-1][-1].last - runs[-1][-1].hold:
                runs[-1].append(p)
            else:
                runs.append([p])
        self.runs = [Run(r, fps) for r in runs]

    def voice(self, x: np.ndarray, sr: int, tempo) -> np.ndarray:
        """A track that is cut, moved and sped up with the picture, at the same pitch, without clicks at the joins."""
        out = np.zeros(round(self.frames / self.fps * sr))
        for i, p in enumerate(self.parts):
            if p.hold:
                continue
            y = tempo(x[round(p.a * sr):round(p.b * sr)], p.rate).copy()
            a, n = round(p.at / self.fps * sr), round(p.frames / self.fps * sr)
            y = np.pad(y, (0, max(0, n - len(y))))[:n]
            k = min(sr // 200, len(y) // 2)
            if i or p.a:
                y[:k] *= np.linspace(0, 1, k)
            if i < len(self.parts) - 1:
                y[len(y) - k:] *= np.linspace(1, 0, k)
            out[a:a + n] = y[:len(out) - a]
        return out

    def fade(self, x: np.ndarray, sr: int) -> np.ndarray:
        """The whole mix goes quiet where the picture goes black."""
        x = x.copy()
        for kind, at, n in self.fades:
            a, b = round(at / self.fps * sr), min(len(x), round((at + n) / self.fps * sr))
            x[a:b] *= np.linspace(*((0, 1) if kind == "in" else (1, 0)), max(0, b - a))
        return x
