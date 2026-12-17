"""Saying one line of the script again, with the voice and settings the project already uses. Each new take costs ElevenLabs credits."""
from __future__ import annotations

import base64, functools, json, os, re, subprocess, sys, time
from pathlib import Path

import numpy as np
import requests

from . import cues, jobs
from .cues import SR, Take, Timeline
from .paths import DATA, Project, inside

FASTEST = 1.25      # a longer line is sped up this much at most. Beyond it a voice sounds rushed
TOO_LONG = 1.4      # times the room. Longer is refused before any credits are spent


class CannotSpeak(Exception):
    pass


def script(p: Project) -> list[str]:
    """Read the way the projects' own tts.py reads it."""
    if not p.script.is_file():
        return []
    return [x.split("|", 1)[1].strip() for x in p.script.read_text(encoding="utf-8").splitlines() if "|" in x and not x.startswith("#")]


def words(p: Project) -> list[dict]:
    """The spoken words, each with its script line (1 is the first). line is None when the script and the recording differ."""
    raw = json.loads(p.words.read_text(encoding="utf-8")) if p.words.is_file() else []
    counts = [len(x.split()) for x in script(p)]
    line = [i + 1 for i, n in enumerate(counts) for _ in range(n)] if sum(counts) == len(raw) else [None] * len(raw)
    return [{"w": w["w"].strip(), "s": w["s"], "e": w["e"], "line": n} for w, n in zip(raw, line)]


def lines(p: Project, t: Timeline) -> list[dict]:
    """Every line, where it is, and how much room a new version has before the next one starts."""
    by: dict[int, list[dict]] = {}
    for w in words(p):
        if w["line"]:
            by.setdefault(w["line"], []).append(w)
    out, end = [], t.frames / t.fps
    text = script(p)
    numbers = sorted(by)
    for k, n in enumerate(numbers):
        s, e = by[n][0]["s"], by[n][-1]["e"]
        before = by[numbers[k - 1]][-1]["e"] if k else 0
        after = by[numbers[k + 1]][0]["s"] if k + 1 < len(numbers) else end
        start = max(before, s - 0.1)
        out.append({"line": n, "text": text[n - 1], "s": s, "e": e, "start": start, "end": max(e, min(after - 0.03, e + 0.3)), "room": max(0.2, after - 0.06 - start), "next": after})
    return out


def why_not(p: Project, t: Timeline) -> str | None:
    if t.voice.kind == "lockedMix":
        return "In this video the voice and the sounds are one finished track, so a single line cannot be replaced."
    if t.voice.kind != "voice" or not p.voice.is_file() or not p.tts_py.is_file():
        return "This project has no separate voice recording made with ElevenLabs."
    if not lines(p, t):
        return "The script and the recorded words do not match, so the lines cannot be found in the recording."
    if not os.environ.get("ELEVENLABS_API_KEY", "").strip():
        return "No ElevenLabs key is set up for the Studio."
    return None


# Runs the project's tts.py with the network, the key and every file write taken away, and reports what it would have asked for
WATCH = r'''
import builtins, io, json, os, pathlib, runpy, socket, subprocess, sys, urllib.request
asked = []
def blocked(*a, **k): raise OSError("no network here")
socket.socket.connect = blocked; socket.create_connection = blocked
def urlopen(req, *a, **k):
    asked.append({"url": req.full_url, "body": json.loads(req.data)})
    return io.BytesIO(b"")
urllib.request.urlopen = urlopen
pathlib.Path.exists = lambda self, **k: False
pathlib.Path.write_bytes = lambda self, data: len(data)
pathlib.Path.write_text = lambda self, data, *a, **k: len(data)
opened = io.open
def reading(f, mode="r", *a, **k):
    if set(mode) & set("wax+"): raise OSError("nothing is written here")
    return opened(f, mode, *a, **k)
builtins.open = io.open = reading
subprocess.Popen = os.system = os.replace = os.rename = os.remove = os.unlink = blocked
os.environ["ELEVENLABS_API_KEY"] = "none"
real, sys.stdout = sys.stdout, io.StringIO()
try: runpy.run_path(sys.argv[1], run_name="__main__")
except BaseException as e: print(type(e).__name__, e, file=sys.stderr)
real.write(json.dumps(asked))
'''


@functools.lru_cache(16)
def _asked(path: str, _tts: int, _script: int) -> list[dict]:
    env = {k: v for k, v in os.environ.items() if k != "ELEVENLABS_API_KEY"} | {"PYTHONDONTWRITEBYTECODE": "1"}
    r = subprocess.run([sys.executable, "-c", WATCH, path], capture_output=True, text=True, encoding="utf-8", env=env, timeout=60)
    try:
        return json.loads(r.stdout)
    except ValueError:
        return []


def settings(p: Project, line: int) -> dict:
    """{voice, model, voice_settings} of the request that made this line."""
    asked = _asked(str(p.tts_py), p.tts_py.stat().st_mtime_ns, p.script.stat().st_mtime_ns)
    if len(asked) != len(script(p)):
        raise CannotSpeak("This project's voice was not recorded line by line, so one line cannot be matched to it.")
    a = asked[line - 1]
    m = re.search(r"/v1/text-to-speech/([A-Za-z0-9]+)", a["url"])
    if not m:
        raise CannotSpeak("The voice this project uses could not be found.")
    return {"voice": m[1], "model": a["body"].get("model_id", "eleven_multilingual_v2"), "voice_settings": a["body"].get("voice_settings", {})}


def estimate(row: dict, text: str) -> float:
    """Seconds, from how fast this very line was spoken."""
    return (row["e"] - row["s"]) * len(text) / max(1, len(row["text"]))


def speak(p: Project, t: Timeline, line: int, text: str) -> dict:
    """Record one new take. The paid recording is kept, whatever happens to it in the editor."""
    row = next(x for x in lines(p, t) if x["line"] == line)
    k = settings(p, line)
    now = {i + 1: x for i, x in enumerate(script(p))} | {x.line: x.text for x in t.takes}
    near = lambda *n: " ".join(now[i] for i in n if i in now)
    jobs.report("ElevenLabs is recording the line")
    body = {"text": text, "model_id": k["model"], "voice_settings": k["voice_settings"], "previous_text": near(line - 2, line - 1), "next_text": near(line + 1, line + 2)}
    try:
        r = requests.post(f"https://api.elevenlabs.io/v1/text-to-speech/{k['voice']}/with-timestamps", params={"output_format": "mp3_44100_128"}, json=body, headers={"xi-api-key": os.environ["ELEVENLABS_API_KEY"].strip()}, timeout=180)
    except requests.RequestException as e:
        raise CannotSpeak(f"ElevenLabs could not be reached ({type(e).__name__}). It may still have counted the credits.")
    if r.status_code != 200:
        try:
            d = r.json()["detail"]
            why = d["message"] if isinstance(d, dict) else str(d)
        except (ValueError, KeyError, TypeError):
            why = ""
        raise CannotSpeak(f"ElevenLabs refused the line (error {r.status_code}). {why[:200]}".strip())
    got = r.json()
    folder = DATA / "takes" / p.slug
    name = f"{line:03d}-{time.time_ns() // 1_000_000}"
    cues.write_atomic(folder / f"{name}.mp3", base64.b64decode(got["audio_base64"]))
    cues.write_atomic(folder / f"{name}.json", json.dumps({"line": line, "text": text, "alignment": got.get("alignment")}, ensure_ascii=False).encode())
    return fit(p, t, row, name)


def _spoken(x: np.ndarray) -> tuple[float, float]:
    """Where the speech is in the recording."""
    loud = np.flatnonzero(np.abs(x) > 0.012)
    if not len(loud):
        raise CannotSpeak("The new recording is silent.")
    return max(0.0, loud[0] / SR - 0.03), min(len(x) / SR, loud[-1] / SR + 0.12)


def _level(x: np.ndarray) -> float:
    """Loudness while speaking: pauses do not count."""
    n = SR // 50
    e = np.sqrt((x[: len(x) // n * n].reshape(-1, n) ** 2).mean(1)) if len(x) >= n else np.zeros(1)
    return float(np.sqrt((e[e > e.max() * 0.15] ** 2).mean())) if e.max() > 0 else 0.0


def _timed(text: str, alignment: dict | None, a: float, b: float) -> list[dict]:
    """Seconds in the recording for each word of the text."""
    if alignment and "".join(alignment["characters"]) == text:
        s, e = alignment["character_start_times_seconds"], alignment["character_end_times_seconds"]
        return [{"w": m[0], "s": s[m.start()], "e": e[m.end() - 1]} for m in re.finditer(r"\S+", text)]
    per = (b - a) / max(1, len(text))
    return [{"w": m[0], "s": a + m.start() * per, "e": a + m.end() * per} for m in re.finditer(r"\S+", text)]


def fit(p: Project, t: Timeline, row: dict, name: str) -> dict:
    """A recording as a Take in the place of the old line: same start, same loudness, and a little faster when it is too long."""
    f = inside(DATA / "takes" / p.slug, f"{name}.mp3")
    info = json.loads(f.with_suffix(".json").read_text(encoding="utf-8"))
    x, old = cues.decode(f), cues.decode(p.voice)
    a, b = _spoken(x)
    tempo = min(FASTEST, max(1.0, (b - a) / row["room"]))
    gain = _level(old[int(row["start"] * SR):int(row["end"] * SR)]) / max(1e-6, _level(x[int(a * SR):int(b * SR)]))
    gain = min(gain, 0.98 / max(1e-6, float(np.abs(x).max())), 20) or 1.0
    place = lambda v: round(min(t.frames / t.fps, row["start"] + max(0, v - a) / tempo), 3)
    take = Take(line=row["line"], text=info["text"], file=f.name, start=row["start"], end=row["end"], at=row["start"], clipStart=a, clipEnd=b, tempo=round(tempo, 4), gain=round(gain, 4),
                words=[{"w": w["w"][:80], "s": place(w["s"]), "e": place(w["e"])} for w in _timed(info["text"], info["alignment"], a, b)])
    return {"take": take.model_dump(), "over": round(max(0.0, (b - a) / tempo - row["room"]), 2)}


def takes(p: Project, t: Timeline) -> dict[int, list[dict]]:
    """Every recording made so far, newest first."""
    if not p.voice.is_file():
        return {}
    rows, out = {x["line"]: x for x in lines(p, t)}, {}
    for f in sorted((DATA / "takes" / p.slug).glob("*.mp3"), reverse=True):
        row = rows.get(int(f.stem[:3]))
        if row and f.with_suffix(".json").is_file():
            try:
                out.setdefault(row["line"], []).append(fit(p, t, row, f.stem))
            except (CannotSpeak, ValueError, KeyError, OSError, RuntimeError):
                pass                                    # one damaged recording must not hide the others
    return out
