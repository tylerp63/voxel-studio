"""Two channel profiles, and a private YouTube draft. Nothing here posts publicly."""
from __future__ import annotations

import json, os, re, subprocess, sys
from pathlib import Path

from .paths import DATA, HOME, NotFound, Project

IDS = ("channel-1", "channel-2")
TITLE_MAX = 100
HOOK_MAX = 40
SCRIPT = HOME.parent / "claude-shorts-skills" / "automation" / "youtube_upload.py"
ACCOUNT = re.compile(r"[a-z0-9][a-z0-9-]{0,40}")


class NeedYes(Exception):
    """The caller has not confirmed an upload."""


class NotReady(Exception):
    """YouTube is not signed in, or the upload was refused."""


def _blank() -> list[dict]:
    return [
        {"id": "channel-1", "name": "Channel 1", "topic": "Minecraft stories", "voice": "Warm, short sentences", "look": "Bright daytime, big captions", "hooks": [], "sent": []},
        {"id": "channel-2", "name": "Channel 2", "topic": "Minecraft facts", "voice": "Curious and a little dry", "look": "Night, smaller captions", "hooks": [], "sent": []},
    ]


def youtube_dir() -> Path:
    override = os.environ.get("SHORTS_UPLOADER_DIR")
    if override:
        return Path(override)
    base = os.environ.get("APPDATA") or str(Path.home() / ".config")
    return Path(base) / "minecraft-shorts-uploader"


def token_path(account: str) -> Path:
    if not ACCOUNT.fullmatch(account):
        raise NotReady("That channel cannot have its own YouTube sign-in.")
    return youtube_dir() / f"token-{account}.json"


def _read() -> list[dict]:
    f = DATA / "channels.json"
    if not f.is_file():
        return _blank()
    try:
        got = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return _blank()
    by_id = {x.get("id"): x for x in got if isinstance(x, dict)}
    out = []
    for base in _blank():
        row = by_id.get(base["id"]) or {}
        out.append({
            "id": base["id"],
            "name": _text(row.get("name"), base["name"], 60),
            "topic": _text(row.get("topic"), base["topic"], 120),
            "voice": _text(row.get("voice"), base["voice"], 160),
            "look": _text(row.get("look"), base["look"], 160),
            "hooks": _lines(row.get("hooks")),
            "sent": _lines(row.get("sent")),
        })
    return out


def _text(value, fallback: str, limit: int) -> str:
    if not isinstance(value, str) or not value.strip():
        return fallback
    return " ".join(value.split())[:limit]


def _lines(value) -> list[str]:
    if not isinstance(value, list):
        return []
    out = []
    for item in value:
        if isinstance(item, str) and item.strip():
            out.append(" ".join(item.split())[:140])
        if len(out) >= HOOK_MAX:
            break
    return out


def _write(rows: list[dict]) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = DATA / "channels.json.tmp"
    tmp.write_text(json.dumps(rows, indent=2), encoding="utf-8")
    tmp.replace(DATA / "channels.json")


def listed() -> list[dict]:
    """What the screen shows. Sign-in is a yes or no. The saved sign-in itself is never read."""
    from . import tiktok
    saved = (youtube_dir() / "token.json").is_file()
    ready = (youtube_dir() / "client_secret.json").is_file()
    tiktok_ready = tiktok.can_sign_in()
    return [row | {"signedIn": token_path(row["id"]).is_file(), "savedSignIn": saved, "canSignIn": ready, "tiktokSignedIn": tiktok.signed_in(row["id"]), "tiktokCanSignIn": tiktok_ready} for row in _read()]


def one(account: str) -> dict:
    found = next((x for x in listed() if x["id"] == account), None)
    if not found:
        raise NotFound("no such channel")
    return found


def update(account: str, name: str, topic: str, voice: str, look: str, hooks: list[str]) -> dict:
    rows = _read()
    row = next((x for x in rows if x["id"] == account), None)
    if not row:
        raise NotFound("no such channel")
    row.update(name=_text(name, row["name"], 60), topic=_text(topic, row["topic"], 120), voice=_text(voice, row["voice"], 160), look=_text(look, row["look"], 160), hooks=_lines(hooks))
    _write(rows)
    return one(account)


def remember(account: str, title: str) -> None:
    """Keep a title that was sent, so a later draft can warn about a repeat."""
    rows = _read()
    target = next(x for x in rows if x["id"] == account)
    target["sent"] = _lines([title, *target["sent"]])
    _write(rows)


def warning(account: str, title: str) -> str | None:
    row = one(account)
    needle = title.strip().lower()
    if any(x.lower() == needle for x in row["sent"]):
        return "This channel already uploaded a video with this title."
    if any(x.lower() == needle for x in row["hooks"]):
        return "This channel already used this opening line."
    return None


def video_for(p: Project) -> tuple[Path, str]:
    """The newest export, or the finished video if nothing has been exported yet."""
    exports = sorted(p.exports.glob("*.mp4"), key=lambda f: f.stat().st_mtime) if p.exports.is_dir() else []
    if exports:
        return exports[-1], "export"
    folder = p.out / "final"
    finals = [f for f in folder.glob("*.mp4") if "preview" not in f.stem.lower()] if folder.is_dir() else []
    if not finals:
        raise NotFound("export a video first")
    return max(finals, key=lambda f: f.stat().st_mtime), "original"


def _safe(text: str) -> str:
    line = (text.strip().splitlines() or ["YouTube did not finish."])[-1][:300]
    if any(word in line.lower() for word in ("secret", "token", "bearer", "ya29")):
        return "YouTube did not finish."
    return line


def _run(args: list[str]) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, env=os.environ.copy())


def use_saved(account: str) -> dict:
    """Point this channel at the sign-in already saved on this computer. The file is copied, not shown."""
    one(account)
    src = youtube_dir() / "token.json"
    if not src.is_file():
        raise NotReady("There is no saved YouTube sign-in on this computer.")
    dest = token_path(account)
    if not dest.is_file():
        dest.write_bytes(src.read_bytes())
    return one(account)


def sign_in(account: str) -> str:
    one(account)
    secret = youtube_dir() / "client_secret.json"
    if not secret.is_file():
        raise NotReady(f"YouTube sign-in needs the Google client file in {youtube_dir()}.")
    got = _run(["--auth", "--account", account])
    if got.returncode != 0:
        raise NotReady(_safe(got.stderr))
    return "Signed in."


def send_private(p: Project, account: str, title: str) -> dict:
    title = " ".join(title.split())
    if not title or len(title) > TITLE_MAX:
        raise NotReady(f"The title needs 1 to {TITLE_MAX} characters.")
    row = one(account)
    if not row["signedIn"]:
        raise NotReady("This channel is not signed in to YouTube yet.")
    path, kind = video_for(p)
    note = warning(account, title)
    got = _run(["--account", account, "--file", str(path), "--title", title, "--description", row["topic"], "--privacy", "private"])
    if got.returncode != 0:
        raise NotReady(_safe(got.stderr or got.stdout))
    link = next((line.split(": ", 1)[1].strip() for line in got.stdout.splitlines() if line.startswith("Uploaded as private:")), "")
    if not link:
        raise NotReady("The upload finished without a video link.")
    rows = _read()
    target = next(x for x in rows if x["id"] == account)
    target["sent"] = _lines([title, *target["sent"]])
    _write(rows)
    return {"link": link, "file": path.name, "kind": kind, "warning": note}
