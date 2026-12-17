"""A TikTok inbox draft. This never calls the direct-post endpoint, so nothing is published."""
from __future__ import annotations

import base64, hashlib, json, os, secrets, time, urllib.error, urllib.parse, urllib.request, webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from . import channels
from .paths import Project

INBOX = "https://open.tiktokapis.com/v2/post/publish/inbox/video/init/"
STATUS = "https://open.tiktokapis.com/v2/post/publish/status/fetch/"
TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/"
AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/"
REDIRECT = "http://127.0.0.1:53682/callback"
SCOPE = "video.upload"
MIN_CHUNK = 5 * 1024 * 1024
MAX_CHUNK = 64 * 1024 * 1024
MAX_LAST = 128 * 1024 * 1024


class NotReady(Exception):
    """TikTok is not signed in, or the draft was refused."""


def plan(size: int) -> tuple[int, int]:
    """chunk_size and total_chunk_count, using TikTok's published limits."""
    if size < 1:
        raise NotReady("The video file is empty.")
    if size <= MAX_CHUNK:
        return size, 1
    chunk = 10 * 1024 * 1024
    count = size // chunk
    if count > 1000:
        chunk = MAX_CHUNK
        count = size // chunk
    if count < 1 or count > 1000:
        raise NotReady("This video is too big for a TikTok draft.")
    last = size - (count - 1) * chunk
    if last < MIN_CHUNK or last > MAX_LAST:
        raise NotReady("This video does not fit TikTok's upload sizes.")
    return chunk, count


def can_sign_in() -> bool:
    return _client() is not None


def signed_in(account: str) -> bool:
    if account not in channels.IDS:
        return False
    data = _token(account)
    return bool(data and data.get("access_token"))


def sign_in(account: str) -> str:
    channels.one(account)
    pair = _client()
    if not pair:
        raise NotReady("TikTok sign-in needs the client key and secret from your TikTok developer app.")
    verifier, challenge = _pkce()
    state = secrets.token_urlsafe(24)
    query = urllib.parse.urlencode({
        "client_key": pair[0], "response_type": "code", "scope": SCOPE,
        "redirect_uri": REDIRECT, "state": state,
        "code_challenge": challenge, "code_challenge_method": "S256",
    })
    got: dict[str, str] = {}

    class Once(BaseHTTPRequestHandler):
        def do_GET(self):
            parsed = urllib.parse.urlsplit(self.path)
            if parsed.path != "/callback":
                self.send_error(404)
                return
            params = urllib.parse.parse_qs(parsed.query)
            got["state"] = params.get("state", [""])[0]
            got["code"] = params.get("code", [""])[0]
            got["error"] = params.get("error", [""])[0]
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            self.wfile.write(b"<p>You can close this tab and return to Voxel Studio.</p>")

        def log_message(self, fmt, *args):
            return

    try:
        server = HTTPServer(("127.0.0.1", 53682), Once)
    except OSError:
        raise NotReady("TikTok sign-in needs port 53682 free on this computer.") from None
    webbrowser.open(f"{AUTH_URL}?{query}")
    deadline = time.time() + 180
    server.timeout = 1
    try:
        while not got and time.time() < deadline:
            server.handle_request()
    finally:
        server.server_close()
    if got.get("error"):
        raise NotReady("TikTok sign-in was cancelled.")
    if not got.get("code") or not secrets.compare_digest(got.get("state", ""), state):
        raise NotReady("TikTok sign-in did not finish. Try again.")
    saved = _form(TOKEN_URL, {
        "client_key": pair[0], "client_secret": pair[1], "code": got["code"],
        "grant_type": "authorization_code", "redirect_uri": REDIRECT, "code_verifier": verifier,
    })
    _write_token(account, saved)
    return "Signed in."


def send_inbox(p: Project, account: str, title: str) -> dict:
    title = " ".join(title.split())
    if not title or len(title) > channels.TITLE_MAX:
        raise NotReady(f"The title needs 1 to {channels.TITLE_MAX} characters.")
    if not signed_in(account):
        raise NotReady("This channel is not signed in to TikTok yet.")
    path, kind = channels.video_for(p)
    note = channels.warning(account, title)
    token = _fresh(account)
    size = path.stat().st_size
    chunk, count = plan(size)
    started = _json(_api("POST", INBOX, token, {"source_info": {"source": "FILE_UPLOAD", "video_size": size, "chunk_size": chunk, "total_chunk_count": count}}))
    data = started.get("data") if isinstance(started.get("data"), dict) else {}
    upload = str(data.get("upload_url") or "")
    publish = str(data.get("publish_id") or "")
    _check_upload(upload)
    if not publish:
        raise NotReady("TikTok did not accept the draft.")
    with path.open("rb") as video:
        for index in range(count):
            start = index * chunk
            blob = video.read(size - start if index == count - 1 else chunk)
            end = start + len(blob) - 1
            status, _, _ = _request("PUT", upload, {
                "Content-Type": "video/mp4", "Content-Length": str(len(blob)),
                "Content-Range": f"bytes {start}-{end}/{size}",
            }, blob, timeout=300)
            expect = 201 if index == count - 1 else 206
            if status != expect:
                raise NotReady("TikTok did not take the video file.")
    checked = _json(_api("POST", STATUS, token, {"publish_id": publish}))
    state = str((checked.get("data") or {}).get("status") or "")
    if state == "FAILED":
        raise NotReady(_safe(str((checked.get("data") or {}).get("fail_reason") or "TikTok refused the draft.")))
    channels.remember(account, title)
    where = "It is in your TikTok inbox." if state == "SEND_TO_USER_INBOX" else "TikTok is still receiving it. Check your inbox in a minute."
    return {"publishId": publish, "file": path.name, "kind": kind, "warning": note, "note": where}


def _check_upload(url: str) -> None:
    parts = urllib.parse.urlsplit(url)
    host = parts.hostname or ""
    if parts.scheme != "https" or not (host == "tiktokapis.com" or host.endswith(".tiktokapis.com")):
        raise NotReady("TikTok returned an upload address this app will not use.")


def _fresh(account: str) -> str:
    data = _token(account)
    if not data or not data.get("access_token"):
        raise NotReady("This channel is not signed in to TikTok yet.")
    if float(data.get("expires_at") or 0) > time.time():
        return str(data["access_token"])
    pair, refresh = _client(), str(data.get("refresh_token") or "")
    if not pair or not refresh:
        raise NotReady("The TikTok sign-in expired. Sign in again.")
    saved = _form(TOKEN_URL, {"client_key": pair[0], "client_secret": pair[1], "grant_type": "refresh_token", "refresh_token": refresh})
    saved.setdefault("refresh_token", refresh)
    _write_token(account, saved)
    return str(saved["access_token"])


def _form(url: str, fields: dict) -> dict:
    status, _, raw = _request("POST", url, {"Content-Type": "application/x-www-form-urlencoded", "Cache-Control": "no-cache"}, urllib.parse.urlencode(fields).encode())
    if status != 200:
        raise NotReady("TikTok sign-in did not finish.")
    got = _json_quiet(raw)
    if not got.get("access_token"):
        raise NotReady(_safe(str(got.get("error_description") or got.get("error") or "TikTok sign-in did not finish.")))
    return got


def _api(method: str, url: str, token: str, body: dict) -> dict:
    status, _, raw = _request(method, url, {"Authorization": f"Bearer {token}", "Content-Type": "application/json; charset=UTF-8"}, json.dumps(body).encode())
    got = _json_quiet(raw)
    code = str((got.get("error") or {}).get("code") or "")
    if status != 200 or (code and code != "ok"):
        raise NotReady(_safe(str((got.get("error") or {}).get("message") or "TikTok did not accept the draft.")))
    return got


def _json(got: dict) -> dict:
    return got


def _json_quiet(raw: bytes) -> dict:
    try:
        got = json.loads(raw.decode())
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise NotReady("TikTok did not answer in a way this app understands.") from None
    if not isinstance(got, dict):
        raise NotReady("TikTok did not answer in a way this app understands.")
    return got


def _request(method: str, url: str, headers: dict, body: bytes | None = None, timeout: int = 120) -> tuple[int, dict, bytes]:
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as res:
            return res.status, dict(res.headers), res.read()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read()
    except (urllib.error.URLError, TimeoutError, OSError):
        raise NotReady("TikTok could not be reached.") from None


def _client() -> tuple[str, str] | None:
    key, secret = os.environ.get("TIKTOK_CLIENT_KEY", "").strip(), os.environ.get("TIKTOK_CLIENT_SECRET", "").strip()
    if _one_line(key) and _one_line(secret):
        return key, secret
    appdata = os.environ.get("APPDATA")
    if appdata:
        root = Path(appdata) / "OpenBot" / "agent-api-keys" / ".vault"
        if root.is_dir():
            keys, secrets_ = sorted(root.glob("*/TIKTOK_CLIENT_KEY")), sorted(root.glob("*/TIKTOK_CLIENT_SECRET"))
            if keys and secrets_:
                key, secret = _read_line(keys[0]), _read_line(secrets_[0])
                if key and secret:
                    return key, secret
    f = _dir() / "client.json"
    if not f.is_file():
        return None
    try:
        got = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(got, dict):
        return None
    key, secret = str(got.get("client_key") or "").strip(), str(got.get("client_secret") or "").strip()
    return (key, secret) if _one_line(key) and _one_line(secret) else None


def _one_line(value: str) -> bool:
    return bool(value) and "\n" not in value and "\r" not in value


def _read_line(path: Path) -> str:
    try:
        value = path.read_text(encoding="utf-8-sig").strip()
    except (OSError, UnicodeDecodeError):
        return ""
    return value if _one_line(value) else ""


def _dir() -> Path:
    override = os.environ.get("VOXEL_TIKTOK_DIR")
    if override:
        return Path(override)
    base = os.environ.get("APPDATA") or str(Path.home() / ".config")
    return Path(base) / "voxel-studio-tiktok"


def _token_path(account: str) -> Path:
    if not channels.ACCOUNT.fullmatch(account):
        raise NotReady("That channel cannot have its own TikTok sign-in.")
    return _dir() / f"token-{account}.json"


def _token(account: str) -> dict | None:
    f = _token_path(account)
    if not f.is_file():
        return None
    try:
        got = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return None
    return got if isinstance(got, dict) else None


def _write_token(account: str, got: dict) -> None:
    expires = int(got.get("expires_in") or 0)
    row = {
        "access_token": str(got["access_token"]),
        "refresh_token": str(got.get("refresh_token") or ""),
        "open_id": str(got.get("open_id") or ""),
        "scope": str(got.get("scope") or SCOPE),
        "expires_at": time.time() + max(0, expires - 60),
    }
    folder = _dir()
    folder.mkdir(parents=True, exist_ok=True)
    tmp = folder / f"token-{account}.json.tmp"
    tmp.write_text(json.dumps(row), encoding="utf-8")
    tmp.replace(_token_path(account))


def _pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode()).digest()
    return verifier, base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def _safe(text: str) -> str:
    text = " ".join(str(text).split())[:200]
    if any(word in text.lower() for word in ("token", "secret", "bearer", "act.", "rft.")):
        return "TikTok did not finish."
    return text or "TikTok did not finish."
