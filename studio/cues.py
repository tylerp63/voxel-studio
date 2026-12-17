"""The sound timeline format (projects/<slug>/audio/sfx_timeline.json) and how it becomes audio.

VoxelCut can use this file without the app:
    .venv/Scripts/python.exe -m studio.cues <slug> <out.wav>
"""
from __future__ import annotations

import functools, hashlib, json, os, shutil, subprocess, sys, threading, wave
from pathlib import Path
from typing import Annotated, Literal, Union

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import pace
from .paths import DATA, NotFound, Project, inside, project, sfx

SR = 48000


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class McSource(Strict):
    """A real Minecraft clip, path inside mc-assets/sounds/."""
    kind: Literal["mc"]
    path: str = Field(max_length=300)


class ElSource(Strict):
    """A generated ElevenLabs effect that is already in mc-assets/sfx-cache/."""
    kind: Literal["el"]
    file: str = Field(max_length=200)
    prompt: str = Field("", max_length=500)


class ClipSource(Strict):
    """Audio the importer could not turn into settings, kept as a file in the project's audio/sfx_clips/."""
    kind: Literal["clip"]
    file: str = Field(max_length=200)
    label: str = Field("", max_length=200)


class UploadSource(Strict):
    """An MP3 or WAV the user added. One copy lives in the Studio data folder and is shared by every project."""
    kind: Literal["upload"]
    file: str = Field(max_length=200)
    label: str = Field("", max_length=200)


Source = Annotated[Union[McSource, ElSource, ClipSource, UploadSource], Field(discriminator="kind")]


class Shape(Strict):
    """Everything that changes how one sound is built. Same Shape, same audio."""
    source: Source
    pitch: float = Field(1.0, ge=0.25, le=4)
    offset: float = Field(0.0, ge=0, le=600)          # seconds skipped at the start of the sound
    dur: float | None = Field(None, gt=0, le=600)      # None: natural length. Longer than the sound: it loops, and offset is where in the loop it starts
    fadeIn: float = Field(0.003, ge=0, le=60)
    fadeOut: float = Field(0.03, ge=0, le=60)
    muffle: int = Field(0, ge=0, le=400)               # 0 clear, higher is duller


class Cue(Shape):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")
    frame: float = Field(ge=0, le=200_000)             # timeline frame, at Timeline.fps
    level: float = Field(0.4, ge=0, le=20)             # the loudest point of the sound. The app sets 0 to 1; a sound.py may go higher
    duck: float = Field(0.5, ge=0, le=1)               # volume kept while the voice speaks (1: no ducking)
    mute: bool = False
    lane: int = Field(0, ge=0, le=60)


class Voice(Strict):
    """What the sounds sit on: the voice, or a finished mix that could not be split."""
    kind: Literal["voice", "lockedMix", "none"]
    gain: float = Field(1.0, ge=0, le=20)
    mute: bool = False


Id = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")]
Second = Annotated[float, Field(ge=0, le=7200)]
Color = Annotated[str, Field(pattern=r"^#[0-9a-f]{6}$")]


class Caption(Strict):
    id: Id
    s: Second                                          # shown from s to e
    e: Second
    text: str = Field(max_length=80)
    color: Color = "#ffffff"
    hot: list[Annotated[int, Field(ge=0, le=80)]] = Field([], max_length=81)     # which words take hotColor
    hotColor: Color = "#ffd23f"


class Captions(Strict):
    """Captions the Studio draws. They need the caption-free picture underneath."""
    y: int = Field(1265, ge=0, le=1860)                # top of the text on the 1080x1920 frame
    size: int = Field(10, ge=4, le=20)                 # screen pixels per Minecraft font pixel. Long text shrinks to fit
    items: list[Caption] = Field(max_length=1500)


class Word(Strict):
    w: str = Field(max_length=80)
    s: Second
    e: Second


class Take(Strict):
    """One spoken line said again. The old line is silenced from start to end and the new one is laid at `at`."""
    line: int = Field(ge=1, le=500)
    text: str = Field(max_length=600)
    file: str = Field(max_length=200)                  # in the Studio data folder, takes/<slug>/
    start: Second
    end: Second
    at: Second
    clipStart: Second                                  # the spoken part of the file
    clipEnd: Second
    tempo: float = Field(1.0, ge=0.5, le=2)
    gain: float = Field(1.0, ge=0, le=20)
    words: list[Word] = Field(max_length=200)


class Shot(Strict):
    """A shot that was rendered again, laid over frames start..end (end not included) of the finished video."""
    start: int = Field(ge=0, le=400_000)
    end: int = Field(gt=0, le=400_000)
    clean: bool                                        # rendered without captions
    file: str = Field(max_length=200)                  # in the Studio data folder, shots/<slug>/


class Effect(Strict):
    id: Id
    kind: Literal["zoom", "shake"]
    start: int = Field(ge=0, le=200_000)               # timeline frames, end not included
    end: int = Field(gt=0, le=200_000)
    amount: float = Field(gt=0, le=1)                  # zoom 0.2: 20 % closer. shake 0.02: up to 2 % of the width


class Pace(Strict):
    """A part of the video that is taken out (rate 0) or played at another speed. Nothing else on the timeline moves."""
    id: Id
    start: int = Field(ge=0, le=200_000)               # timeline frames, end not included
    end: int = Field(gt=0, le=200_000)
    rate: float = Field(ge=0, le=3)

    @model_validator(mode="after")
    def known_rate(self):
        if 0 < self.rate < 0.5:
            raise ValueError("a speed must be 0.5 to 3, or 0 to take the part out")
        return self


class Timeline(Strict):
    version: Literal[1] = 1
    fps: float = Field(30, gt=0, le=240)
    frames: int = Field(gt=0, le=200_000)
    voice: Voice
    cues: list[Cue] = Field(max_length=3000)
    importedFrom: str | None = None                     # sha256 of the sound.py this came from
    # everything below is left out of an older file, and then changes nothing
    captions: Captions | None = None                    # None: the ones already in the picture stay
    takes: list[Take] = Field([], max_length=500)
    shots: list[Shot] = Field([], max_length=1000)
    effects: list[Effect] = Field([], max_length=60)
    pace: list[Pace] = Field([], max_length=200)

    @model_validator(mode="after")
    def unique_ids(self):
        if len({c.id for c in self.cues}) != len(self.cues):
            raise ValueError("two sounds share an id")
        return self

    @model_validator(mode="after")
    def edits_fit(self):
        for what, ranges in (("shots", [(x.start, x.end, x.clean) for x in self.shots]), ("speed changes or cuts", [(x.start, x.end, 0) for x in self.pace])):
            ranges = sorted(ranges, key=lambda r: (r[2], r[0]))
            if any(a >= b for a, b, _ in ranges) or any(x[2] == y[2] and y[0] < x[1] for x, y in zip(ranges, ranges[1:])):
                raise ValueError(f"two {what} overlap, or one is empty")
        if any(x.end > self.frames for x in self.pace) or any(x.start >= x.end for x in self.effects):
            raise ValueError("an edit is empty or runs past the end of the video")
        gone = sum(x.end - x.start for x in self.pace if x.rate == 0)
        if gone and gone > self.frames - self.fps:
            raise ValueError("the cuts must leave at least one second of video")
        if len({x.line for x in self.takes}) != len(self.takes):
            raise ValueError("a line can only have one new take in use")
        return self


def source_file(p: Project, s: Source) -> Path:
    if s.kind == "mc":
        return inside(sfx.SOUNDS, s.path)
    if s.kind == "el":
        return inside(sfx.CACHE, s.file)
    if s.kind == "upload":
        return inside(DATA / "uploads", s.file)
    return inside(p.clips, s.file)


@functools.lru_cache(maxsize=600)
def _decode(path: str, mtime: int) -> np.ndarray:
    x = sfx.decode(path, SR)
    x.flags.writeable = False
    return x


def decode(path: Path) -> np.ndarray:
    return _decode(str(path), path.stat().st_mtime_ns)


def shape_audio(p: Project, c: Shape) -> np.ndarray:
    """One sound with its settings applied, before its level. The order matches the projects' sound.py."""
    x = sfx._repitch(decode(source_file(p, c.source)), c.pitch)
    start = int(SR * c.offset)
    if c.dur and len(x):
        x = x[(start + np.arange(max(1, int(SR * c.dur)))) % len(x)]
    else:
        x = x[start:]
    if not len(x):
        x = np.zeros(SR // 100)                         # everything was skipped: silence that can still be played
    if c.muffle > 1:
        x = np.convolve(x, np.ones(c.muffle) / c.muffle, mode="same")
    x = x.copy()
    i, j = min(len(x), int(SR * c.fadeIn)), min(len(x), int(SR * c.fadeOut))
    x[:i] *= np.linspace(0, 1, i)
    x[len(x) - j:] *= np.linspace(1, 0, j)
    return x


def peak_scale(x: np.ndarray, level: float) -> np.ndarray:
    return x * (level / max(1e-6, np.abs(x).max())) if len(x) else x


def base_file(p: Project, t: Timeline) -> Path | None:
    return {"voice": p.voice, "lockedMix": p.old_mix, "none": None}[t.voice.kind]


_voices = threading.Lock()   # the editor asks for the sound and its loudness curve together: one builds the file, the other waits


def voice_file(p: Project, t: Timeline) -> Path | None:
    """What the sounds sit on, with every rewritten line in place."""
    base = base_file(p, t)
    if not t.takes or t.voice.kind != "voice" or not base:
        return base
    key = json.dumps([p.slug, base.stat().st_mtime_ns, [x.model_dump() for x in t.takes]], sort_keys=True).encode()
    out = DATA / "voices" / f"{p.slug}-{etag(key)}.wav"
    with _voices:
        if not out.is_file():
            v = decode(base).copy()
            fade = SR // 200
            for x in t.takes:                           # all old lines go first: the room of one can reach into the next
                a, b = int(x.start * SR), min(len(v), int(x.end * SR))
                ramp = min(fade, max(0, b - a) // 2)
                if b > a:
                    v[a:a + ramp] *= np.linspace(1, 0, ramp)
                    v[a + ramp:b - ramp] = 0
                    v[b - ramp:b] *= np.linspace(0, 1, ramp)
            for x in t.takes:
                y = tempo(decode(inside(DATA / "takes" / p.slug, x.file))[int(x.clipStart * SR):int(x.clipEnd * SR)], x.tempo) * x.gain
                i = int(x.at * SR)
                y = y[:max(0, round(t.frames / t.fps * SR) - i)]
                v = np.pad(v, (0, max(0, i + len(y) - len(v))))
                v[i:i + len(y)] += y
            write_wav(out, v)
    return out


def tempo(x: np.ndarray, rate: float) -> np.ndarray:
    """Faster or slower speech at the same pitch."""
    if abs(rate - 1) < 1e-3 or not len(x):
        return x
    r = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-af", f"atempo={rate:.5f}", "-f", "f32le", "-"], input=x.astype("<f4").tobytes(), capture_output=True)
    if r.returncode:
        raise RuntimeError("ffmpeg: " + r.stderr.decode(errors="replace")[-300:])
    y, n = np.frombuffer(r.stdout, "<f4").astype(np.float64), round(len(x) / rate)
    return np.pad(y, (0, max(0, n - len(y))))[:n]


def write_wav(out: Path, x: np.ndarray) -> Path:
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f"{out.name}.tmp{os.getpid()}-{threading.get_ident()}")
    with wave.open(str(tmp), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes((np.clip(x, -1, 1) * 32767).astype("<i2").tobytes())
    os.replace(tmp, out)
    return out


BED = 3.0   # seconds. A longer sound is a bed (wind, music) and follows the new length; a shorter one rings out as it is


def events(p: Project, t: Timeline, clock: "pace.Clock") -> list[dict]:
    """The sounds at their place in the finished video."""
    out = []
    for c in t.cues:
        if c.mute:
            continue
        x = shape_audio(p, c)
        loud = c.level / max(1e-6, np.abs(x).max())
        at = c.frame / t.fps
        if t.pace:
            end = at + len(x) / SR
            skip = clock.next_kept(at) - at
            if at + skip >= min(end, clock.seconds_in):
                continue                                # all of it was inside a part that is gone
            want = clock.out(min(end, clock.seconds_in)) - clock.out(at + skip) + max(0, end - clock.seconds_in)
            changes = {"offset": min(600, c.offset + skip), "dur": c.dur - skip if c.dur else None} if skip else {}
            left = len(x) / SR - skip
            if len(x) > BED * SR and abs(want - left) > 0.01 and (want < left or c.dur):
                changes |= {"dur": min(600, want), "fadeOut": min(want, max(c.fadeOut, 0.08))}
            if changes:
                x = shape_audio(p, c.model_copy(update=changes))
            at = clock.out(at + skip)
        out.append({"audio": x * loud, "sec": at, "duck": False if c.duck >= 1 else c.duck or 1e-9})
    return out


def render(p: Project, t: Timeline, out: Path) -> Path:
    """The final mix as a WAV, through the engine's own mixer."""
    out.parent.mkdir(parents=True, exist_ok=True)
    from . import media                                # it needs this module first
    clock = pace.Clock(t, media.probe(p.video)["fps"] if p.video.is_file() else pace.FPS)
    sounds = events(p, t, clock)
    base = None if t.voice.mute else voice_file(p, t)
    paced = base and t.pace
    if paced:
        base = write_wav(out.with_name(f"{out.stem}-voice.wav"), clock.audio(decode(base), SR, tempo))
    try:
        if t.voice.kind == "lockedMix" and base and not sounds and t.voice.gain == 1:
            return Path(shutil.copy(base, out))         # already mastered: a second limiter would change it
        return sfx.mix_audio(base, sounds, out, sr=SR, fps=t.fps, voice_gain=t.voice.gain, duration_sec=clock.seconds_out)
    finally:
        if paced:
            base.unlink(missing_ok=True)


def load(p: Project) -> Timeline:
    if not p.timeline.is_file():
        raise NotFound("this project has not been opened in the Studio yet")
    return Timeline.model_validate_json(p.timeline.read_bytes())


def dumps(t: Timeline) -> bytes:
    return (json.dumps(t.model_dump(), indent=1, ensure_ascii=False) + "\n").encode()


def etag(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f"{path.name}.tmp{os.getpid()}")
    tmp.write_bytes(data)
    os.replace(tmp, path)


if __name__ == "__main__":
    pr = project(sys.argv[1])
    print(render(pr, load(pr), Path(sys.argv[2])))
