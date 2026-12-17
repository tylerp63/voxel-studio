"""Stories, styles, characters and batches. Nothing here renders: a finished script is handed over to the engine's
minecraft-story skill as a locked SCRIPT.md plus a STYLE.json, without a separate approval, and the finished project
is linked back by slug."""
from __future__ import annotations

import itertools, json, os, re, shutil, threading, urllib.error, urllib.request, zipfile
from pathlib import Path

from . import paths
from .paths import NotFound

MAX_RUNS = 12
WORLDS = ("minecraft", "roblox")
MODES = ("same-story", "same-style")
CREDITS_PER_CHAR = 1          # ElevenLabs bills about one credit per spoken character (an estimate)
CHARACTER_EXT = (".glb", ".gltf", ".fbx", ".obj", ".png")
CHARACTER_MAX = 50 * 1024 * 1024
_LINE = re.compile(r"B\d{2} \| (.+)")
STARTER_STYLES = (
    {"name": "Calm storyteller", "voice": "calm, curious narrator", "captions": "big white words with a black outline, two at a time", "music": "soft ambient bed"},
    {"name": "Fast hype", "voice": "fast, excited narrator", "captions": "bold yellow words, one at a time", "music": "upbeat drums"},
    {"name": "Spooky night", "voice": "low, whispering narrator", "captions": "pale green words", "music": "dark drone"},
)


_SEED_LOCK = threading.Lock()


class NotReady(Exception):
    """The request cannot be done as asked."""


def _file(name: str) -> Path:
    return paths.DATA / "batch" / f"{name}.json"


def _seed_styles() -> None:
    """The three starter styles, written only when the styles file does not exist yet. Deleting them keeps them gone."""
    with _SEED_LOCK:                                      # two first requests at once must not both seed
        if not _file("styles").is_file():
            _write("styles", [{"id": f"style-{n}", "world": "minecraft", "characters": []} | s for n, s in enumerate(STARTER_STYLES, 1)])


def _read(name: str) -> list[dict]:
    if name == "styles":                                  # every read of the style library goes through the seed
        _seed_styles()
    f = _file(name)
    try:
        got = json.loads(f.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    return [x for x in got if isinstance(x, dict)] if isinstance(got, list) else []


def _write(name: str, rows: list[dict]) -> None:
    f = _file(name)
    f.parent.mkdir(parents=True, exist_ok=True)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, indent=2), encoding="utf-8")
    tmp.replace(f)


def _next(prefix: str, rows: list[dict]) -> str:
    n = max((int(m.group(1)) for r in rows if (m := re.fullmatch(rf"{prefix}-(\d+)", str(r.get("id", "")))) ), default=0)
    return f"{prefix}-{n + 1}"


def _text(value, limit: int, what: str, required: bool = True) -> str:
    text = " ".join(str(value or "").split())[:limit]
    if required and not text:
        raise NotReady(f"Write the {what} first.")
    return text


# ---- references: saved for later, optional ----

def references() -> list[dict]:
    return _read("references")


def add_reference(kind: str, label: str, value: str) -> dict:
    if kind not in ("link", "file", "note"):
        raise NotReady("A reference is a link, a file or a note.")
    value = _text(value, 2000, "reference")
    if kind == "link" and not re.fullmatch(r"https?://\S+", value):
        raise NotReady("A link starts with http:// or https://.")
    if kind == "file" and not Path(value).is_file():
        raise NotReady("That file is not on this computer.")
    rows = _read("references")
    row = {"id": _next("ref", rows), "kind": kind, "label": _text(label, 80, "label", False) or value[:40], "value": value}
    _write("references", rows + [row])
    return row


def remove_reference(ref_id: str) -> None:
    _drop("references", ref_id)


# ---- characters: 3D models, one set per world ----

def characters() -> list[dict]:
    return _read("characters")


def add_character(world: str, name: str, filename: str, data: bytes) -> dict:
    if world not in WORLDS:
        raise NotReady("Pick Minecraft or Roblox.")
    ext = Path(filename).suffix.lower()
    if ext not in CHARACTER_EXT:
        raise NotReady("A character is a GLB, GLTF, FBX, OBJ or PNG skin file.")
    if not data or len(data) > CHARACTER_MAX:
        raise NotReady("A character file is up to 50 MB and cannot be empty.")
    rows = _read("characters")
    cid = _next("char", rows)
    folder = paths.DATA / "characters"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{cid}{ext}").write_bytes(data)
    row = {"id": cid, "world": world, "name": _text(name, 60, "name"), "file": f"{cid}{ext}"}
    _write("characters", rows + [row])
    return row


def remove_character(char_id: str) -> None:
    rows = _read("characters")
    gone = next((r for r in rows if r["id"] == char_id), None)
    if not gone:
        raise NotFound("no such character")
    if any(char_id in s.get("characters", []) for s in _read("styles")):
        raise NotReady("A style still uses this character. Remove it from the style first.")
    (paths.DATA / "characters" / gone["file"]).unlink(missing_ok=True)
    _write("characters", [r for r in rows if r["id"] != char_id])


# ---- styles: a saved bundle ----

def styles() -> list[dict]:
    return [s | {"ready": s["world"] == "minecraft"} for s in _read("styles")]


def save_style(style_id: str | None, name: str, world: str, voice: str, captions: str, music: str, character_ids: list[str]) -> dict:
    if world not in WORLDS:
        raise NotReady("Pick Minecraft or Roblox.")
    known = {c["id"]: c for c in _read("characters")}
    for cid in character_ids:
        if cid not in known:
            raise NotReady("A character in this style no longer exists.")
        if known[cid]["world"] != world:
            raise NotReady(f"{known[cid]['name']} belongs to the other world.")
    rows = _read("styles")
    row = {"id": style_id or _next("style", rows), "name": _text(name, 60, "name"), "world": world,
           "voice": _text(voice, 160, "voice", False), "captions": _text(captions, 160, "captions", False),
           "music": _text(music, 160, "music", False), "characters": list(dict.fromkeys(character_ids))}
    if style_id:
        if not any(r["id"] == style_id for r in rows):
            raise NotFound("no such style")
        rows = [row if r["id"] == style_id else r for r in rows]
    else:
        rows.append(row)
    _write("styles", rows)
    return row


def remove_style(style_id: str) -> None:
    if any(style_id in b["styles"] for b in _read("batches")):
        raise NotReady("A batch uses this style.")
    _drop("styles", style_id)


def _drop(name: str, row_id: str) -> None:
    rows = _read(name)
    kept = [r for r in rows if r["id"] != row_id]
    if len(kept) == len(rows):
        raise NotFound("not found")
    _write(name, kept)


# ---- batches ----

def batches() -> list[dict]:
    return [_public(b) for b in _read("batches")]


def one(batch_id: str) -> dict:
    b = next((x for x in _read("batches") if x["id"] == batch_id), None)
    if not b:
        raise NotFound("no such batch")
    return _public(b)


def _public(b: dict) -> dict:
    chars = sum(len(r["script"]) for r in b["runs"] if r.get("script"))
    return b | {"estimate": estimate(b)}


def estimate(b: dict) -> dict:
    spoken = [r for r in b["runs"] if r["status"] in ("empty", "written", "handed-off", "done")]
    per = sum(len(" ".join(_LINE.findall(r["script"]))) if r.get("script") else 600 for r in spoken)
    return {"videos": len(b["runs"]), "credits": per * CREDITS_PER_CHAR,
            "note": "About one ElevenLabs credit per spoken character, an estimate. A video without a script yet counts as 600."}


def create_batch(mode: str, stories: list[str], style_ids: list[str], reference_ids: list[str]) -> dict:
    if mode not in MODES:
        raise NotReady("Pick same story with different styles, or same style with different stories.")
    stories = [_text(s, 400, "story") for s in stories if str(s).strip()]
    style_ids = list(dict.fromkeys(style_ids))
    if mode == "same-story" and len(stories) != 1:
        raise NotReady("Same story needs exactly one story.")
    if mode == "same-style" and len(style_ids) != 1:
        raise NotReady("Same style needs exactly one style.")
    if not stories or not style_ids:
        raise NotReady("Pick at least one story and one style.")
    have = {s["id"]: s for s in _read("styles")}
    if any(i not in have for i in style_ids):
        raise NotReady("A chosen style no longer exists.")
    if (bad := [have[i]["name"] for i in style_ids if have[i]["world"] != "minecraft"]):
        raise NotReady(f"{', '.join(bad)} is a Roblox style. The Roblox renderer is not built yet, so only Minecraft styles can run.")
    refs = {r["id"] for r in _read("references")}
    if any(i not in refs for i in reference_ids):
        raise NotReady("A chosen reference no longer exists.")
    combos = list(itertools.product(stories, style_ids))
    if len(combos) > MAX_RUNS:
        raise NotReady(f"A batch is up to {MAX_RUNS} videos. This one is {len(combos)}. Remove some.")
    rows = _read("batches")
    runs = [{"id": f"run-{n}", "story": s, "style": st, "script": "", "status": "empty", "error": "", "slug": None}
            for n, (s, st) in enumerate(combos, 1)]
    b = {"id": _next("batch", rows), "mode": mode, "styles": style_ids, "references": reference_ids, "runs": runs}
    _write("batches", rows + [b])
    return _public(b)


def _mutate(batch_id: str, run_id: str | None, fn):
    rows = _read("batches")
    b = next((x for x in rows if x["id"] == batch_id), None)
    if not b:
        raise NotFound("no such batch")
    run = None
    if run_id:
        run = next((r for r in b["runs"] if r["id"] == run_id), None)
        if not run:
            raise NotFound("no such video in this batch")
    out = fn(b, run)
    _write("batches", rows)
    return out


def check_script(text: str) -> str:
    lines = [ln.strip() for ln in text.strip().splitlines() if ln.strip()]
    if not 6 <= len(lines) <= 20:
        raise NotReady("A script is 6 to 20 lines.")
    for ln in lines:
        m = _LINE.fullmatch(ln)
        if not m or len(m.group(1)) > 140:
            raise NotReady(f"Each line looks like 'B01 | words' and is up to 140 characters. Fix: {ln[:50]}")
    return "\n".join(lines)


def write_scripts(batch_id: str, writer=None) -> dict:
    """Ask the writer for every video that has no script. A failed one stays empty with its reason, the others go on."""
    writer = writer or gemini_writer
    b = one(batch_id)
    todo = [r for r in b["runs"] if r["status"] == "empty"]
    for r in todo:
        style = next(s for s in _read("styles") if s["id"] == r["style"])
        refs = [x for x in _read("references") if x["id"] in b["references"]]
        try:
            script = check_script(writer(r["story"], style, refs))
            err = ""
        except (NotReady, WriterFailed) as e:
            script, err = "", str(e)
        def put(b, run, script=script, err=err):
            if run["status"] != "empty":
                return
            run["script"], run["error"] = script, err
            if not script:
                return
            try:
                _hand_over(b, run)
            except (OSError, IOError) as e:
                run["status"] = "written"
                run["error"] = f"Could not save: {e}"
        _mutate(batch_id, r["id"], put)
    return one(batch_id)


def edit_script(batch_id: str, run_id: str, text: str) -> dict:
    script = check_script(text)
    def put(b, run):
        if run["status"] in ("handed-off", "done"):
            raise NotReady("This script was already handed over.")
        run.update(script=script, error="")
        try:
            _hand_over(b, run)
        except (OSError, IOError) as e:
            run["status"] = "written"
            run["error"] = f"Could not save: {e}"
    _mutate(batch_id, run_id, put)
    return one(batch_id)


def _hand_over(b: dict, run: dict) -> None:
    """A finished script goes straight to the build folder. There is no separate approval."""
    style = next(s for s in _read("styles") if s["id"] == run["style"])
    folder = paths.DATA / "handoff" / f"{b['id']}-{run['id']}"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "SCRIPT.md").write_text(run["script"] + "\n", encoding="utf-8")
    cast = [c for c in _read("characters") if c["id"] in style["characters"]]
    (folder / "STYLE.json").write_text(json.dumps({"story": run["story"], "style": style, "characters": cast,
                                                   "references": [x for x in _read("references") if x["id"] in b["references"]]}, indent=2), encoding="utf-8")
    run["status"] = "handed-off"
    run["handoff"] = str(folder)


def redo_script(batch_id: str, run_id: str, writer=None) -> dict:
    """Write one new script for a handed-over run that was never built. The old script is kept unless the new one passes."""
    writer = writer or gemini_writer
    run = _unbuilt(batch_id, run_id)
    style = next(s for s in _read("styles") if s["id"] == run["style"])
    refs = [x for x in _read("references") if x["id"] in _batch(batch_id)["references"]]
    try:
        script = check_script(writer(run["story"], style, refs))
    except WriterFailed as e:
        raise NotReady(str(e)) from None
    def put(b, r):
        if r["status"] != "handed-off" or r.get("slug"):
            raise NotReady("Only a script that has not been built yet can be written again.")
        r.update(script=script, error="")
        try:
            _hand_over(b, r)
        except (OSError, IOError) as e:
            r["status"] = "written"
            r["error"] = f"Could not save: {e}"
    _mutate(batch_id, run_id, put)
    return one(batch_id)


def _batch(batch_id: str) -> dict:
    b = next((x for x in _read("batches") if x["id"] == batch_id), None)
    if not b:
        raise NotFound("no such batch")
    return b


def _unbuilt(batch_id: str, run_id: str) -> dict:
    run = next((r for r in _batch(batch_id)["runs"] if r["id"] == run_id), None)
    if not run:
        raise NotFound("no such video in this batch")
    if run["status"] != "handed-off" or run.get("slug"):
        raise NotReady("Only a script that has not been built yet can be written again.")
    return run


def approve(batch_id: str, run_id: str) -> dict:
    """Kept so an older screen can still hand over a script that was saved by hand."""
    def put(b, run):
        if run["status"] == "handed-off":
            return
        if run["status"] != "written" or not run.get("script"):
            raise NotReady("Only a written script can be handed over.")
        _hand_over(b, run)
    _mutate(batch_id, run_id, put)
    return one(batch_id)


def link_project(batch_id: str, run_id: str, slug: str) -> dict:
    """Attach the finished project, so its export can be downloaded from the batch."""
    paths.project(slug)
    def put(_b, run):
        if run["status"] not in ("handed-off", "done"):
            raise NotReady("Hand the script over first.")
        run.update(slug=slug, status="done")
    _mutate(batch_id, run_id, put)
    return one(batch_id)


def remove_batch(batch_id: str) -> None:
    _drop("batches", batch_id)


# ---- the script writer ----

class WriterFailed(Exception):
    """The writer could not answer."""


def gemini_key() -> str | None:
    if v := os.environ.get("GEMINI_API_KEY", "").strip():
        return v
    root = Path(os.environ.get("APPDATA", "")) / "OpenBot" / "agent-api-keys" / ".vault"
    for f in sorted(root.glob("*/GEMINI_API_KEY")) if root.is_dir() else []:
        try:
            v = f.read_text(encoding="utf-8-sig").strip()
        except (OSError, UnicodeDecodeError):
            continue
        if v and "\n" not in v:
            return v
    return None


def writer_ready() -> bool:
    return gemini_key() is not None


def prompt_for(story: str, style: dict, refs: list[dict]) -> str:
    notes = "\n".join(f"- {r['kind']}: {r['value']}" for r in refs) or "- none"
    return (f"Write a vertical short-video voice-over script for this story: {story}\n"
            f"World: {style['world']}. Voice: {style['voice'] or 'plain'}. Reference material:\n{notes}\n"
            "Output ONLY 10 to 14 lines, one spoken sentence each, up to 130 characters, formatted exactly as "
            "'B01 | sentence', 'B02 | sentence' and so on. Open with a hook, end on a twist. No other text.")


def gemini_writer(story: str, style: dict, refs: list[dict]) -> str:
    key = gemini_key()
    if not key:
        raise WriterFailed("Gemini is not connected. Save a GEMINI_API_KEY first.")
    model = os.environ.get("VOXEL_GEMINI_MODEL", "gemini-2.5-flash")
    body = json.dumps({"contents": [{"parts": [{"text": prompt_for(story, style, refs)}]}]}).encode()
    req = urllib.request.Request(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                                 data=body, headers={"Content-Type": "application/json", "x-goog-api-key": key})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            got = json.loads(r.read())
        return got["candidates"][0]["content"]["parts"][0]["text"].replace("```", "").strip()
    except (urllib.error.URLError, OSError, KeyError, IndexError, json.JSONDecodeError) as e:
        raise WriterFailed(f"Gemini did not answer ({type(e).__name__}).") from None


# ---- downloads to this PC ----

def downloads_dir() -> Path:
    return Path(os.environ.get("VOXEL_DOWNLOADS") or Path.home() / "Downloads" / "Voxel Studio")


def exports() -> list[dict]:
    """Newest exported video of each project."""
    out = []
    for folder in sorted((paths.ENGINE / "out").glob("*/studio")):
        files = sorted(folder.glob("*.mp4"), key=lambda f: f.stat().st_mtime)
        if files:
            out.append({"slug": folder.parent.name, "file": files[-1].name, "bytes": files[-1].stat().st_size})
    return out


def _export_path(slug: str) -> Path:
    found = next((e for e in exports() if e["slug"] == slug), None)
    if not found:
        raise NotFound("this project has no export yet")
    return paths.ENGINE / "out" / slug / "studio" / found["file"]


def save_to_pc(slugs: list[str]) -> dict:
    """Copy the newest export of each project into the Downloads folder. A copy never overwrites an earlier one."""
    dest = downloads_dir()
    dest.mkdir(parents=True, exist_ok=True)
    saved = []
    for slug in dict.fromkeys(slugs):
        src = _export_path(slug)
        target = dest / f"{slug}-{src.name}"
        n = 1
        while target.exists() and target.stat().st_size != src.stat().st_size:
            n += 1
            target = dest / f"{slug}-{src.stem}-{n}{src.suffix}"
        if not target.exists():
            shutil.copy2(src, target)
        saved.append(str(target))
    return {"folder": str(dest), "files": saved}


def zip_to_pc(slugs: list[str]) -> dict:
    dest = downloads_dir()
    dest.mkdir(parents=True, exist_ok=True)
    zpath = dest / "voxel-studio-videos.zip"
    n = 1
    while zpath.exists():
        n += 1
        zpath = dest / f"voxel-studio-videos-{n}.zip"
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_STORED) as z:
        for slug in dict.fromkeys(slugs):
            z.write(_export_path(slug), f"{slug}.mp4")
    return {"folder": str(dest), "files": [str(zpath)]}
