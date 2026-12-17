"""The local web server: http://127.0.0.1:4310. It only answers this PC."""
from __future__ import annotations

import hashlib, io, json, os, threading, wave
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import Body, FastAPI, Header, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import Field, StringConstraints, ValidationError
from starlette.concurrency import run_in_threadpool
from starlette.middleware.trustedhost import TrustedHostMiddleware

import numpy as np

from . import batch, captions, channels, cues, ideas, importer, jobs, media, picture, shots, store, tiktok, uploads, voice
from .keyfile import load_elevenlabs_key
from .paths import DATA, HOME, NotFound, inside, project, projects, sfx

load_elevenlabs_key()

PORT = int(os.environ.get("VOXEL_PORT") or 4310)
LOCAL = ("127.0.0.1", "localhost")
app = FastAPI(title="Voxel Studio", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(LOCAL))


@app.middleware("http")
async def same_origin(request: Request, call_next):
    """Another website open in the browser must not be able to change projects, spend credits, or load videos and sounds."""
    origin = request.headers.get("origin")
    if request.url.path.startswith("/api/") and request.headers.get("sec-fetch-site", "none") not in ("same-origin", "none"):
        return JSONResponse({"error": "refused: the request came from another site"}, 403)
    if request.method not in ("GET", "HEAD") and origin and urlsplit(origin).netloc != request.headers.get("host"):
        return JSONResponse({"error": "refused: the request came from another site"}, 403)
    return await call_next(request)


def problem(status: int):
    return lambda _r, e: JSONResponse({"error": str(e)}, status)


app.add_exception_handler(NotFound, problem(404))
app.add_exception_handler(store.Conflict, problem(409))
app.add_exception_handler(importer.ImportFailed, problem(422))
app.add_exception_handler(media.MediaError, problem(422))
app.add_exception_handler(uploads.UploadRejected, problem(400))
app.add_exception_handler(shots.CannotRender, problem(422))
app.add_exception_handler(voice.CannotSpeak, problem(422))
app.add_exception_handler(channels.NeedYes, problem(400))
app.add_exception_handler(channels.NotReady, problem(422))
app.add_exception_handler(ideas.NotReady, problem(422))
app.add_exception_handler(batch.NotReady, problem(422))
app.add_exception_handler(tiktok.NotReady, problem(422))
app.add_exception_handler(ValidationError, lambda _r, e: JSONResponse({"error": f"this project's timeline is damaged: {e.errors()[0]['msg']}"}, 422))


def seconds_of(p) -> float | None:
    """None without a finished video, also while one is still being rendered."""
    try:
        return media.probe(p.video)["seconds"]
    except (NotFound, media.MediaError):
        return None


@app.get("/api/channels")
def list_channels():
    return channels.listed()


@app.put("/api/channels/{account}")
def save_channel(account: str, name: Annotated[str, StringConstraints(strip_whitespace=True, max_length=60), Body()], topic: Annotated[str, StringConstraints(strip_whitespace=True, max_length=120), Body()], voice: Annotated[str, StringConstraints(strip_whitespace=True, max_length=160), Body()], look: Annotated[str, StringConstraints(strip_whitespace=True, max_length=160), Body()], hooks: Annotated[list[Annotated[str, StringConstraints(strip_whitespace=True, max_length=140)]], Body()]):
    return channels.update(account, name, topic, voice, look, hooks)


@app.post("/api/channels/{account}/use-saved")
def use_saved_signin(account: str):
    return channels.use_saved(account)


@app.post("/api/channels/{account}/sign-in")
def channel_sign_in(account: str):
    return jobs.start(f"youtube-auth {account}", lambda: channels.sign_in(account))


@app.get("/api/projects/{slug}/youtube")
def youtube_preview(slug: str, account: Annotated[str, Query()], title: Annotated[str, Query()] = ""):
    p = project(slug)
    path, kind = channels.video_for(p)
    return {"file": path.name, "kind": kind, "warning": channels.warning(account, title) if title.strip() else None, "signedIn": channels.one(account)["signedIn"]}


@app.post("/api/projects/{slug}/youtube")
def youtube_draft(slug: str, account: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40), Body()], title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100), Body()], confirmed: Annotated[bool, Body()] = False):
    if not confirmed:
        raise channels.NeedYes("This uploads a private YouTube draft and was not confirmed.")
    p = project(slug)
    return jobs.start(f"youtube {slug} {account} {title}", lambda: channels.send_private(p, account, title))


@app.get("/api/ideas")
def list_ideas():
    return ideas.listed()


@app.post("/api/ideas")
def add_idea(line: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=140), Body()], channel: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40), Body()]):
    return ideas.add(line, channel)


@app.put("/api/ideas/{idea_id}")
def save_idea(idea_id: str, line: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=140), Body()], channel: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40), Body()], day: Annotated[str | None, Body()] = None, note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=400), Body()] = ""):
    return ideas.save(idea_id, line, channel, day, note)


@app.delete("/api/ideas/{idea_id}")
def delete_idea(idea_id: str):
    ideas.remove(idea_id)
    return {"ok": True}


@app.post("/api/channels/{account}/tiktok-sign-in")
def tiktok_sign_in(account: str):
    return jobs.start(f"tiktok-auth {account}", lambda: tiktok.sign_in(account))


@app.get("/api/projects/{slug}/tiktok")
def tiktok_preview(slug: str, account: Annotated[str, Query()], title: Annotated[str, Query()] = ""):
    p = project(slug)
    path, kind = channels.video_for(p)
    return {"file": path.name, "kind": kind, "warning": channels.warning(account, title) if title.strip() else None, "signedIn": tiktok.signed_in(account)}


@app.post("/api/projects/{slug}/tiktok")
def tiktok_draft(slug: str, account: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40), Body()], title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100), Body()], confirmed: Annotated[bool, Body()] = False):
    if not confirmed:
        raise channels.NeedYes("This sends a TikTok inbox draft and was not confirmed.")
    p = project(slug)
    return jobs.start(f"tiktok {slug} {account}", lambda: tiktok.send_inbox(p, account, title))


@app.get("/api/projects")
def list_projects():
    return [{"slug": p.slug, "title": p.title, "hasVideo": (s := seconds_of(p)) is not None, "opened": p.timeline.is_file(), "editable": importer.importable(p),
             "seconds": s} for p in projects()]


first_open = threading.Lock()


@app.post("/api/projects/{slug}/open")
def open_project(slug: str):
    """Everything the editor needs. The first time, it imports the project's sounds."""
    p = project(slug)
    info = media.probe(p.video)
    with first_open:                                      # two tabs opening it at once import it once
        if not p.timeline.is_file():
            importer.create(p, info["seconds"])
    data = p.timeline.read_bytes()
    try:
        t = cues.Timeline.model_validate_json(data)
    except ValidationError as e:
        raise importer.ImportFailed(f"sfx_timeline.json is damaged: {e.errors()[0]['msg']}")
    store.remember(p, data)
    words = voice.words(p)
    changed = bool(t.importedFrom) and p.sound_py.is_file() and hashlib.sha256(p.sound_py.read_bytes()).hexdigest() != t.importedFrom
    return {"slug": slug, "title": p.title, "timeline": t.model_dump(), "etag": cues.etag(data), "video": info, "cuts": shots.cuts(p, t.fps), "words": words, "sourceChanged": changed,
            "shots": shots.listed(p), "captions": captions.defaults(slug, words).model_dump(), "hasClean": has_clean(p)}


def has_clean(p) -> bool:
    try:
        return bool(picture.base_video(p, True))
    except (NotFound, media.MediaError):
        return False


@app.put("/api/projects/{slug}/timeline")
def save_timeline(slug: str, timeline: cues.Timeline, if_match: Annotated[str, Header()]):
    p = project(slug)
    for c in timeline.cues:
        cues.source_file(p, c.source)                     # a missing sound fails here, not in the middle of an export
    for x in timeline.takes:
        inside(DATA / "takes" / p.slug, x.file)
    for x in timeline.shots:
        picture.shot_file(p, x)
    return {"etag": store.save(p, timeline, if_match)}


@app.get("/api/projects/{slug}/original")
def original(slug: str):
    """The timeline as it was the first time the Studio saw this project."""
    return cues.Timeline.model_validate_json(store.first(project(slug))).model_dump()


@app.get("/api/projects/{slug}/base.wav")
def base(slug: str):
    p = project(slug)
    f = cues.voice_file(p, cues.load(p))
    if not f or not f.is_file():
        raise NotFound("this project has no voice")
    return FileResponse(f, media_type="audio/wav", headers={"Cache-Control": "no-cache"})


@app.get("/api/projects/{slug}/speech")
def speech(slug: str):
    """Where the voice is speaking, 0..1, 100 values a second: the curve the mixer ducks with."""
    p = project(slug)
    t = cues.load(p)
    f = cues.voice_file(p, t)
    if not f or not f.is_file():
        return []
    voice, n = sfx.decode(f, cues.SR) * t.voice.gain, round(t.frames / t.fps * cues.SR)
    env = sfx._envelope(np.pad(voice, (0, max(0, n - len(voice))))[:n], cues.SR)     # cut to the video first, as the mixer does
    return [round(float(v), 3) for v in env[:: cues.SR // 100]]


@app.get("/api/projects/{slug}/cue.wav")
def cue_audio(slug: str, shape: Annotated[str, Query(max_length=3000)]):
    """One sound, ready to play, loudest point at 1.0. The exporter builds it with the same function."""
    try:
        s = cues.Shape.model_validate_json(shape)
    except ValidationError as e:
        return JSONResponse({"error": e.errors()[0]["msg"]}, 422)
    x = cues.peak_scale(cues.shape_audio(project(slug), s), 1.0)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(cues.SR)
        w.writeframes((x * 32767).astype("<i2").tobytes())
    return Response(buf.getvalue(), media_type="audio/wav", headers={"Cache-Control": "private, max-age=3600"})


@app.get("/api/projects/{slug}/poster.jpg")
def poster(slug: str):
    return FileResponse(media.poster(project(slug)))


class Picture(cues.Strict):
    """What the live preview film is made of. Everything else is drawn on top of it in the browser."""
    clean: bool = False
    shots: list[cues.Shot] = []


@app.post("/api/projects/{slug}/preview")
def make_preview(slug: str, want: Picture | None = None):
    p, want = project(slug), want or Picture()
    info = media.probe(p.video)
    t = cues.Timeline(frames=max(1, round(info["seconds"] * 30)), voice=cues.Voice(kind="none"), cues=[], shots=want.shots, captions=cues.Captions(items=[]) if want.clean else None)
    f = media.preview_path(p, want.clean, picture.used_shots(t))
    url = f"/api/projects/{slug}/preview.mp4?name={f.name}"
    if f.is_file():
        return jobs.done(url)                             # nothing to wait for, also while a long render runs
    return jobs.start(f"preview {f.name}", lambda: media.preview(p, t) and url)


@app.get("/api/projects/{slug}/preview.mp4")
def preview_file(slug: str, name: Annotated[str, Query(max_length=200)]):
    if not name.startswith(f"{project(slug).slug}-") or not name.endswith(".mp4"):
        raise NotFound("the preview is not ready")
    return FileResponse(inside(DATA / "previews", name), media_type="video/mp4")


@app.get("/api/caption.png")
def caption_image(caption: Annotated[str, Query(max_length=1000)], size: Annotated[int, Query(ge=4, le=20)]):
    """One caption, as the export draws it, in pixels of the 1080x1920 frame."""
    try:
        c = cues.Caption.model_validate_json(caption)
    except ValidationError as e:
        return JSONResponse({"error": e.errors()[0]["msg"]}, 422)
    return Response(captions.png(captions.draw(c, size)), media_type="image/png", headers={"Cache-Control": "private, max-age=3600"})


@app.post("/api/projects/{slug}/shots/render")
def render_shot(slug: str, start: Annotated[int, Body(ge=0)], end: Annotated[int, Body(gt=0)], clean: Annotated[bool, Body()]):
    p = project(slug)
    if clean:
        picture.base_video(p, True)
    return jobs.start(f"shot {slug} {start} {clean}", lambda: shots.render(p, start, end, clean))


@app.post("/api/projects/{slug}/clean")
def make_clean(slug: str):
    p = project(slug)
    return jobs.start(f"clean {slug}", lambda: shots.make_clean(p))


@app.get("/api/projects/{slug}/lines")
def lines(slug: str):
    """The spoken lines, with every recording made for them."""
    p = project(slug)
    t = cues.load(p)
    if t.voice.kind != "voice":
        return {"why": voice.why_not(p, t), "lines": []}
    made = voice.takes(p, t)
    return {"why": voice.why_not(p, t), "lines": [x | {"takes": made.get(x["line"], [])} for x in voice.lines(p, t)]}


@app.post("/api/projects/{slug}/lines/{line}/speak")
def speak(slug: str, line: int, text: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=600), Body()], confirmed: Annotated[bool, Body()] = False):
    """Say one line with new words. Costs credits, so the caller must say the user agreed."""
    p = project(slug)
    t = cues.load(p)
    text = " ".join(text.split())
    if why := voice.why_not(p, t):
        raise voice.CannotSpeak(why)
    row = next((x for x in voice.lines(p, t) if x["line"] == line), None)
    if not row:
        raise NotFound("no such line")
    if len(text.split()) > 200:
        raise voice.CannotSpeak("A line can have at most 200 words.")
    if voice.estimate(row, text) > voice.TOO_LONG * row["room"]:
        raise voice.CannotSpeak(f"That is about {voice.estimate(row, text):.1f} seconds of speech and there is room for {row['room']:.1f}. Make it shorter.")
    if not confirmed:
        return JSONResponse({"error": "recording costs ElevenLabs credits and was not confirmed"}, 400)
    return jobs.start(f"speak {slug} {line} {text}", lambda: voice.speak(p, t, line, text))


class Words(cues.Strict):
    words: list[cues.Word] = Field(max_length=200)
    prefix: str = Field(pattern=r"^[A-Za-z0-9_-]{1,30}$")


@app.post("/api/projects/{slug}/captions")
def line_captions(slug: str, b: Words):
    """Captions for a line that was said again."""
    return [c.model_dump() for c in captions.build([w.model_dump() for w in b.words], captions.look(project(slug).slug), b.prefix)]


def on_screen(slug: str, if_match: str):
    """The saved timeline. If-Match makes sure it is the one on screen."""
    p = project(slug)
    data = p.timeline.read_bytes() if p.timeline.is_file() else b""
    if cues.etag(data) != if_match:
        raise store.Conflict("this project was changed somewhere else since you opened it")
    return p, cues.Timeline.model_validate_json(data)


@app.post("/api/projects/{slug}/check")
def check(slug: str, if_match: Annotated[str, Header()]):
    p, t = on_screen(slug, if_match)
    return jobs.start(f"check {slug} {if_match}", lambda: f"/api/projects/{slug}/check.mp4?v={media.check_copy(p, t).stat().st_mtime_ns}")


@app.get("/api/projects/{slug}/check.mp4")
def check_file(slug: str):
    return FileResponse(inside(DATA / "checks", f"{project(slug).slug}.mp4"), media_type="video/mp4", headers={"Cache-Control": "no-cache"})


@app.post("/api/projects/{slug}/export")
def export(slug: str, if_match: Annotated[str, Header()]):
    p, t = on_screen(slug, if_match)

    def work():
        f = media.export(p, t)
        return {"name": f.name, "path": str(f), "megabytes": round(f.stat().st_size / 1e6)}
    return jobs.start(f"export {slug} {if_match}", work)


@app.post("/api/projects/{slug}/show-exports")
def show_exports(slug: str):
    d = project(slug).exports
    if not d.is_dir():
        raise NotFound("nothing has been exported yet")
    os.startfile(d)
    return {"ok": True}


@app.get("/api/jobs")
def job_board():
    return jobs.board()


@app.get("/api/jobs/{job_id}")
def job(job_id: int):
    j = jobs.get(job_id)
    if not j:
        raise NotFound("the app was restarted while this was running")
    return j


@app.get("/api/sounds")
def sounds():
    made = sorted(sfx.CACHE.glob("*.mp3"), key=lambda f: -f.stat().st_mtime) if sfx.CACHE.is_dir() else []
    body = {"mc": sfx._all_sounds() if sfx.SOUNDS.is_dir() else [], "el": [f.name for f in made], "uploads": uploads.listed(),
             "canGenerate": bool(os.environ.get("ELEVENLABS_API_KEY", "").strip())}
    return JSONResponse(body, headers={"Cache-Control": "no-store"})


@app.get("/api/sounds/file")
def sound_file(kind: str, path: str):
    if kind == "mc":
        root = sfx.SOUNDS
    elif kind == "el":
        root = sfx.CACHE
    elif kind == "upload":
        root = DATA / "uploads"
    else:
        raise NotFound("unknown kind of sound")
    return FileResponse(inside(root, path), headers={"Cache-Control": "private, max-age=3600"})


@app.post("/api/sounds/upload")
async def upload_sound(request: Request, name: Annotated[str, Query(min_length=1, max_length=240)]):
    """Save an MP3 or WAV the user already has. The same bytes are stored once."""
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > uploads.MAX_BYTES:
            raise uploads.UploadRejected("That file is over 20 MB.")
        raw.extend(chunk)
    return await run_in_threadpool(uploads.accept, bytes(raw), name)


@app.post("/api/sounds/generate")
def generate(prompt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=450), Body()], seconds: Annotated[float, Body(ge=0.5, le=30)], confirmed: Annotated[bool, Body()] = False):
    """A new ElevenLabs effect. Costs credits, so the caller must say the user agreed."""
    if not confirmed:
        return JSONResponse({"error": "generating costs ElevenLabs credits and was not confirmed"}, 400)
    prompt = " ".join(prompt.split())

    def work():
        sfx.elevenlabs_sfx(prompt, duration_seconds=seconds)
        return {"kind": "el", "file": sfx.elevenlabs_cache_path(prompt, seconds).name, "prompt": prompt}
    return jobs.start(f"generate {seconds} {prompt}", work)




# ---- batch: stories, styles, characters, downloads ----
Short = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


@app.get("/api/batch/library")
def batch_library():
    return {"references": batch.references(), "styles": batch.styles(), "characters": batch.characters(), "writerReady": batch.writer_ready(), "maxVideos": batch.MAX_RUNS}


@app.post("/api/batch/references")
def batch_add_reference(kind: Annotated[str, Body()], label: Annotated[Short, Body()], value: Annotated[Short, Body()]):
    return batch.add_reference(kind, label, value)


@app.delete("/api/batch/references/{ref_id}")
def batch_remove_reference(ref_id: str):
    batch.remove_reference(ref_id)
    return {}


@app.post("/api/batch/characters")
async def batch_add_character(request: Request, world: Annotated[str, Query()], name: Annotated[str, Query(min_length=1, max_length=60)], filename: Annotated[str, Query(min_length=1, max_length=240)]):
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > batch.CHARACTER_MAX:
            raise batch.NotReady("A character file is up to 50 MB.")
        raw.extend(chunk)
    return await run_in_threadpool(batch.add_character, world, name, filename, bytes(raw))


@app.delete("/api/batch/characters/{char_id}")
def batch_remove_character(char_id: str):
    batch.remove_character(char_id)
    return {}


@app.put("/api/batch/styles")
def batch_save_style(name: Annotated[Short, Body()], world: Annotated[str, Body()], voice: Annotated[Short, Body()] = "", captions: Annotated[Short, Body()] = "", music: Annotated[Short, Body()] = "", characters: Annotated[list[str], Body()] = [], id: Annotated[str | None, Body()] = None):
    return batch.save_style(id, name, world, voice, captions, music, characters)


@app.delete("/api/batch/styles/{style_id}")
def batch_remove_style(style_id: str):
    batch.remove_style(style_id)
    return {}


@app.get("/api/batch")
def batch_list():
    return batch.batches()


@app.post("/api/batch")
def batch_create(mode: Annotated[str, Body()], stories: Annotated[list[Short], Body()], styles: Annotated[list[str], Body()], references: Annotated[list[str], Body()] = []):
    return batch.create_batch(mode, stories, styles, references)


@app.delete("/api/batch/{batch_id}")
def batch_remove(batch_id: str):
    batch.remove_batch(batch_id)
    return {}


@app.post("/api/batch/{batch_id}/write")
def batch_write(batch_id: str):
    batch.one(batch_id)
    return jobs.start(f"batch-write {batch_id}", lambda: batch.write_scripts(batch_id))


@app.put("/api/batch/{batch_id}/runs/{run_id}/script")
def batch_edit(batch_id: str, run_id: str, script: Annotated[str, Body(max_length=4000)]):
    return batch.edit_script(batch_id, run_id, script)


@app.post("/api/batch/{batch_id}/runs/{run_id}/approve")
def batch_approve(batch_id: str, run_id: str):
    return batch.approve(batch_id, run_id)


@app.post("/api/batch/{batch_id}/runs/{run_id}/redo")
def batch_redo(batch_id: str, run_id: str):
    return batch.redo_script(batch_id, run_id)   # writes one script synchronously; a failure leaves the old one as it was


@app.post("/api/batch/{batch_id}/runs/{run_id}/link")
def batch_link(batch_id: str, run_id: str, slug: Annotated[str, Body(embed=True)]):
    return batch.link_project(batch_id, run_id, slug)


@app.get("/api/downloads")
def downloads_list():
    return {"exports": batch.exports(), "folder": str(batch.downloads_dir())}


@app.post("/api/downloads/save")
def downloads_save(slugs: Annotated[list[str], Body()], zip: Annotated[bool, Body()] = False):
    return (batch.zip_to_pc if zip else batch.save_to_pc)(slugs)


@app.post("/api/downloads/show")
def downloads_show():
    folder = batch.downloads_dir()
    folder.mkdir(parents=True, exist_ok=True)
    os.startfile(folder)
    return {}


dist = HOME / "web/dist"
if dist.is_dir():
    app.mount("/", StaticFiles(directory=dist, html=True))
