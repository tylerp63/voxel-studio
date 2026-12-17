"""The sound timeline format (projects/<slug>/audio/sfx_timeline.json) and how it becomes audio.

VoxelCut can use this file without the app:
    .venv/Scripts/python.exe -m studio.cues <slug> <out.wav>
"""
from __future__ import annotations

import functools, hashlib, json, os, shutil, sys
from pathlib import Path
from typing import Annotated, Literal, Union

import numpy as np
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .paths import Project, inside, project, sfx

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


Source = Annotated[Union[McSource, ElSource, ClipSource], Field(discriminator="kind")]


class Shape(Strict):
    """Everything that changes how one sound is built. Same Shape, same audio."""
    source: Source
    pitch: float = Field(1.0, ge=0.25, le=4)
    offset: float = Field(0.0, ge=0, le=600)          # seconds skipped at the start of the sound
    dur: float | None = Field(None, gt=0, le=600)      # None: natural length. Longer than the sound: it loops
    fadeIn: float = Field(0.003, ge=0, le=60)
    fadeOut: float = Field(0.03, ge=0, le=60)
    muffle: int = Field(0, ge=0, le=400)               # 0 clear, higher is duller


class Cue(Shape):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,40}$")
    frame: float = Field(ge=0, le=200_000)             # timeline frame, at Timeline.fps
    level: float = Field(0.4, ge=0, le=1)              # the loudest point of the sound
    duck: float = Field(0.5, ge=0, le=1)               # volume kept while the voice speaks (1: no ducking)
    mute: bool = False
    lane: int = Field(0, ge=0, le=60)


class Voice(Strict):
    """What the sounds sit on: the voice, or a finished mix that could not be split."""
    kind: Literal["voice", "lockedMix", "none"]
    gain: float = Field(1.0, ge=0, le=20)
    mute: bool = False


class Timeline(Strict):
    version: Literal[1] = 1
    fps: float = Field(30, gt=0, le=240)
    frames: int = Field(gt=0, le=200_000)
    voice: Voice
    cues: list[Cue] = Field(max_length=3000)
    importedFrom: str | None = None                     # sha256 of the sound.py this came from

    @model_validator(mode="after")
    def unique_ids(self):
        if len({c.id for c in self.cues}) != len(self.cues):
            raise ValueError("two sounds share an id")
        return self


def source_file(p: Project, s: Source) -> Path:
    if s.kind == "mc":
        return inside(sfx.SOUNDS, s.path)
    return inside(sfx.CACHE if s.kind == "el" else p.clips, s.file)


@functools.lru_cache(maxsize=600)
def _decode(path: str, mtime: int) -> np.ndarray:
    x = sfx.decode(path, SR)
    x.flags.writeable = False
    return x


def decode(path: Path) -> np.ndarray:
    return _decode(str(path), path.stat().st_mtime_ns)


def shape_audio(p: Project, c: Shape) -> np.ndarray:
    """One sound with its settings applied and its loudest point at 1.0. The order matches the projects' sound.py."""
    x = sfx._repitch(decode(source_file(p, c.source)), c.pitch)
    if c.offset:
        x = x[min(int(SR * c.offset), max(0, len(x) - 1)):]
    if c.dur and len(x):
        n = max(1, int(SR * c.dur))
        x = np.tile(x, n // len(x) + 1)[:n]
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


def render(p: Project, t: Timeline, out: Path) -> Path:
    """The final mix as a WAV, through the engine's own mixer."""
    out.parent.mkdir(parents=True, exist_ok=True)
    events = [{"audio": peak_scale(shape_audio(p, c), c.level), "frame": c.frame, "duck": False if c.duck >= 1 else c.duck or 1e-9}
              for c in t.cues if not c.mute]
    base = None if t.voice.mute else base_file(p, t)
    if t.voice.kind == "lockedMix" and base and not events and t.voice.gain == 1:
        return Path(shutil.copy(base, out))                 # already mastered: a second limiter would change it
    return sfx.mix_audio(base, events, out, sr=SR, fps=t.fps, voice_gain=t.voice.gain, duration_sec=t.frames / t.fps)


def load(p: Project) -> Timeline:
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
