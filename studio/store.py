"""Every saved timeline is kept in data/studio.db, so nothing the Studio overwrites is lost."""
from __future__ import annotations

import sqlite3, threading, time

from . import cues
from .paths import DATA, NotFound, Project

_lock = threading.Lock()


class Conflict(Exception):
    """The file changed since it was opened (another tab, or VoxelCut)."""


def _db() -> sqlite3.Connection:
    DATA.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(DATA / "studio.db")
    db.execute("CREATE TABLE IF NOT EXISTS timeline_versions (id INTEGER PRIMARY KEY, slug TEXT NOT NULL, etag TEXT NOT NULL, saved_at REAL NOT NULL, body BLOB NOT NULL)")
    return db


def remember(p: Project, data: bytes) -> None:
    db = _db()
    try:
        with db:
            last = db.execute("SELECT etag FROM timeline_versions WHERE slug=? ORDER BY id DESC LIMIT 1", (p.slug,)).fetchone()
            if not last or last[0] != cues.etag(data):
                db.execute("INSERT INTO timeline_versions (slug, etag, saved_at, body) VALUES (?,?,?,?)", (p.slug, cues.etag(data), time.time(), data))
    finally:
        db.close()


def first(p: Project) -> bytes:
    db = _db()
    try:
        row = db.execute("SELECT body FROM timeline_versions WHERE slug=? ORDER BY id LIMIT 1", (p.slug,)).fetchone()
    finally:
        db.close()
    if not row:
        raise NotFound("this project has not been opened yet")
    return row[0]


def save(p: Project, t: cues.Timeline, expected: str) -> str:
    with _lock:
        if not p.timeline.is_file():
            raise NotFound("this project has not been opened yet")
        now = p.timeline.read_bytes()
        if cues.etag(now) != expected:
            raise Conflict("this project was changed somewhere else since you opened it")
        data = cues.dumps(t)
        remember(p, now)
        remember(p, data)
        cues.write_atomic(p.timeline, data)
        return cues.etag(data)
