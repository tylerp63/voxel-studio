"""A local idea box and a week calendar. Saving an idea never starts a render."""
from __future__ import annotations

import json, re
from datetime import date, timedelta

from . import channels
from . import paths
from .paths import NotFound

MAX = 80
LINE = 140
NOTE = 400
_ID = re.compile(r"idea-(\d+)")


class NotReady(Exception):
    """The idea could not be saved."""


def listed() -> list[dict]:
    rows = _read()
    return [_public(row, rows) for row in rows]


def add(line: str, channel: str) -> dict:
    channels.one(channel)
    rows = _read()
    if len(rows) >= MAX:
        raise NotReady(f"The idea box holds {MAX} ideas. Remove one first.")
    row = {"id": _next(rows), "line": _line(line), "channel": channel, "day": None, "note": ""}
    rows.insert(0, row)
    _write(rows)
    return _public(row, rows)


def save(idea_id: str, line: str, channel: str, day: str | None, note: str) -> dict:
    channels.one(channel)
    rows = _read()
    row = next((x for x in rows if x["id"] == idea_id), None)
    if not row:
        raise NotFound("no such idea")
    row.update(line=_line(line), channel=channel, day=_day(day), note=_note(note))
    _write(rows)
    return _public(row, rows)


def remove(idea_id: str) -> None:
    rows = _read()
    kept = [x for x in rows if x["id"] != idea_id]
    if len(kept) == len(rows):
        raise NotFound("no such idea")
    _write(kept)


def _public(row: dict, rows: list[dict]) -> dict:
    repeat = channels.warning(row["channel"], row["line"])
    twin = any(x["id"] != row["id"] and x["channel"] == row["channel"] and x["line"].lower() == row["line"].lower() for x in rows)
    if twin:
        extra = "This channel already has this idea."
        repeat = f"{repeat} {extra}" if repeat else extra
    return dict(row) | {"warning": repeat}


def _line(value: str) -> str:
    text = " ".join(value.split())
    if not text:
        raise NotReady("Write the idea first.")
    return text[:LINE]


def _note(value: str) -> str:
    return " ".join(value.split())[:NOTE]


def _day(value: str | None) -> str | None:
    if value is None or not str(value).strip():
        return None
    text = str(value).strip()
    try:
        found = date.fromisoformat(text)
    except ValueError:
        raise NotReady("Pick a real day.") from None
    if found.isoformat() != text:
        raise NotReady("Pick a real day.")
    today = date.today()
    if not today - timedelta(days=370) <= found <= today + timedelta(days=800):
        raise NotReady("Pick a day from the past year or the next two years.")
    return found.isoformat()


def _next(rows: list[dict]) -> str:
    n = 0
    for row in rows:
        if m := _ID.fullmatch(row["id"]):
            n = max(n, int(m.group(1)))
    return f"idea-{n + 1}"


def _read() -> list[dict]:
    f = paths.DATA / "ideas.json"
    if not f.is_file():
        return []
    try:
        got = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    out = []
    for item in got if isinstance(got, list) else []:
        if not isinstance(item, dict) or not _ID.fullmatch(str(item.get("id", ""))):
            continue
        if item.get("channel") not in channels.IDS:
            continue
        try:
            line, day = _line(str(item.get("line", ""))), _day(item.get("day"))
        except NotReady:
            continue
        out.append({"id": item["id"], "line": line, "channel": item["channel"], "day": day, "note": _note(str(item.get("note") or ""))})
        if len(out) >= MAX:
            break
    return out


def _write(rows: list[dict]) -> None:
    paths.DATA.mkdir(parents=True, exist_ok=True)
    tmp = paths.DATA / "ideas.json.tmp"
    tmp.write_text(json.dumps([{k: row[k] for k in ("id", "line", "channel", "day", "note")} for row in rows], indent=2), encoding="utf-8")
    tmp.replace(paths.DATA / "ideas.json")
