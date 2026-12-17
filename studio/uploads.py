"""MP3 and WAV files the user adds. One copy is shared by every project."""
from __future__ import annotations

import hashlib, json, os, re, subprocess, threading
from pathlib import Path

from . import cues
from .paths import DATA, sfx

MAX_BYTES = 20 * 1024 * 1024
MAX_SECONDS = 60
TOO_LONG = "That sound needs to be between a moment and 60 seconds."
_NAME = re.compile(r"[0-9a-f]{16}\.(mp3|wav)")
_LOCK = threading.Lock()


class UploadRejected(Exception):
    """The file is the wrong type, too big, too long, or not readable audio."""


def root() -> Path:
    d = DATA / "uploads"
    d.mkdir(parents=True, exist_ok=True)
    return d


def clean_label(name: str) -> str:
    """The file's own name, for the library. Never used as a path."""
    base = name.replace("\\", "/").split("/")[-1]
    base = "".join(ch for ch in base if ch >= " " and ch != "\x7f").strip().strip(".")
    return base[:180]


def listed() -> list[dict]:
    with _LOCK:
        return _listed()


def accept(raw: bytes, original_name: str) -> dict:
    """Store a checked file, or return the copy already stored for these exact bytes."""
    label = clean_label(original_name)
    ext = Path(label).suffix.lower()
    if ext not in (".mp3", ".wav"):
        raise UploadRejected("Upload an MP3 or WAV file.")
    if len(raw) > MAX_BYTES:
        raise UploadRejected("That file is over 20 MB.")
    if len(raw) < 32:
        raise UploadRejected("That file is empty.")
    digest = hashlib.sha256(raw).hexdigest()[:16]
    with _LOCK:
        found = _match(digest)
        if found:
            _remember(found.name, label)
            return _source(found.name, label)
        dest = root() / f"{digest}{ext}"
        tmp = root() / f"{digest}{ext}.part"
        tmp.write_bytes(raw)
        if _claimed(tmp) > 3 * MAX_SECONDS:                # an estimate: only used to not decode hours of sound
            tmp.unlink(missing_ok=True)
            raise UploadRejected(TOO_LONG)
        try:
            audio = sfx.decode(tmp, cues.SR)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise UploadRejected("That file could not be read as an MP3 or WAV.") from None
        seconds = len(audio) / cues.SR
        if not (0 < seconds <= MAX_SECONDS):
            tmp.unlink(missing_ok=True)
            raise UploadRejected(TOO_LONG)
        os.replace(tmp, dest)
        _remember(dest.name, label)
        return _source(dest.name, label)


def _claimed(f: Path) -> float:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)], capture_output=True, text=True)
    try:
        return float(r.stdout)
    except ValueError:
        return 0.0


def _match(digest: str) -> Path | None:
    hits = [p for p in root().glob(digest + ".*") if p.is_file() and _NAME.fullmatch(p.name)]
    return hits[0] if hits else None


def _source(file: str, label: str) -> dict:
    return {"kind": "upload", "file": file, "label": label}


def _names_path() -> Path:
    return root() / "names.json"


def _read_names() -> dict[str, str]:
    path = _names_path()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {k: v for k, v in data.items() if isinstance(k, str) and isinstance(v, str)}


def _remember(file: str, label: str) -> None:
    names = _read_names()
    names[file] = label or file
    cues.write_atomic(_names_path(), (json.dumps(names, indent=1, ensure_ascii=False) + "\n").encode())


def _listed() -> list[dict]:
    folder = DATA / "uploads"
    if not folder.is_dir():
        return []
    names = _read_names()
    files = [p for p in folder.iterdir() if p.is_file() and _NAME.fullmatch(p.name)]
    files.sort(key=lambda p: -p.stat().st_mtime)
    return [_source(p.name, names.get(p.name) or p.name) for p in files]
