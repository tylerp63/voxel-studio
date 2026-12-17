"""Where things live. The engine's own files are read only for the Studio, except the ones listed in `Project`."""
from __future__ import annotations

import json, os, re, sys
from dataclasses import dataclass
from pathlib import Path

HOME = Path(__file__).resolve().parents[1]
ENGINE = Path(os.environ.get("VOXEL_ENGINE") or HOME.parent / "claude-shorts-skills/engines/minecraft").resolve()
DATA = Path(os.environ.get("VOXEL_DATA") or HOME / "data").resolve()
SLUG = re.compile(r"[a-z0-9][a-z0-9-]{0,80}")

sys.path.insert(0, str(ENGINE / "scripts/mcshort"))
import sfx  # noqa: E402  the engine's mixer: the Studio never has its own copy of the maths


class NotFound(Exception):
    """A project, sound or video that does not exist."""


@dataclass(frozen=True)
class Project:
    slug: str

    @property
    def dir(self) -> Path: return ENGINE / "projects" / self.slug
    @property
    def out(self) -> Path: return ENGINE / "out" / self.slug
    @property
    def sound_py(self) -> Path: return self.dir / "sound.py"
    @property
    def voice(self) -> Path: return self.dir / "audio/vo.wav"
    @property
    def old_mix(self) -> Path: return self.out / "final/stems/mix.wav"
    @property
    def cuts(self) -> Path: return self.dir / "audio/cuts.json"
    @property
    def words(self) -> Path: return self.dir / "audio/words.json"
    @property
    def video(self) -> Path: return self.out / "final/parts/video.mp4"
    @property
    def clean(self) -> Path:
        """The same picture without captions. The engine makes it: render_final.mjs --no-captions --dir out/<slug>/no-captions"""
        return self.out / "no-captions/parts/video.mp4"
    @property
    def script(self) -> Path: return self.dir / "SCRIPT.md"
    @property
    def tts_py(self) -> Path: return self.dir / "audio/tts.py"

    @property
    def plan(self) -> Path:
        f = self.dir / "anim/project.json"
        stage = json.loads(f.read_text(encoding="utf-8")).get("stage") if f.is_file() else None
        public = ENGINE / "public"                          # as render_final.mjs reads it: with or without "public/" in front
        f = Path(os.path.normpath(public / (stage or f"mc-preview/{self.slug}").removeprefix("public/") / "short/plan.json"))
        return f if f.is_relative_to(public) else public / "mc-preview" / self.slug / "short/plan.json"

    # the only places the Studio writes outside its own data folder
    @property
    def timeline(self) -> Path: return self.dir / "audio/sfx_timeline.json"
    @property
    def clips(self) -> Path: return self.dir / "audio/sfx_clips"
    @property
    def exports(self) -> Path: return self.out / "studio"

    @property
    def title(self) -> str:
        finals = sorted((self.out / "final").glob("*.mp4"), key=lambda p: p.stat().st_mtime)
        names = [p.stem for p in finals if "preview" not in p.stem.lower()]
        return re.sub(r"\s*\([^)]*\)$", "", names[-1]) if names else self.slug.replace("-", " ").title()


def project(slug: str) -> Project:
    p = Project(slug)
    if not SLUG.fullmatch(slug) or not p.dir.is_dir():
        raise NotFound(f"no project called {slug!r}")
    return p


def projects() -> list[Project]:
    root = ENGINE / "projects"
    return [Project(d.name) for d in sorted(root.iterdir()) if d.is_dir() and SLUG.fullmatch(d.name)] if root.is_dir() else []


def inside(root: Path, rel: str) -> Path:
    """root/rel, refused when it leaves root or is not a file."""
    p = (root / rel).resolve()
    if not p.is_relative_to(root.resolve()) or not p.is_file():
        raise NotFound(f"no such file: {rel}")
    return p
