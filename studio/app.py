"""The local web server: http://127.0.0.1:4310. It only answers this PC."""
from __future__ import annotations

import hashlib, io, json, os, wave
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import Body, FastAPI, Header, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import cues, importer, jobs, media, store
from .paths import HOME, NotFound, inside, project, projects, sfx

PORT = int(os.environ.get("VOXEL_PORT") or 4310)
LOCAL = ("127.0.0.1", "localhost")
app = FastAPI(title="Voxel Studio", docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(LOCAL))


@app.middleware("http")
async def same_origin(request: Request, call_next):
    """Another website open in the browser must not be able to change projects or spend credits."""
    origin = request.headers.get("origin")
    if request.method not in ("GET", "HEAD") and origin and urlsplit(origin).netloc != request.headers.get("host"):
        return JSONResponse({"error": "refused: the request came from another site"}, 403)
    return await call_next(request)


def problem(status: int):
    return lambda _r, e: JSONResponse({"error": str(e)}, status)


app.add_exception_handler(NotFound, problem(404))
app.add_exception_handler(store.Conflict, problem(409))
app.add_exception_handler(importer.ImportFailed, problem(422))
app.add_exception_handler(media.MediaError, problem(422))


def read_json(path, default):
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else default


@app.get("/api/projects")
def list_projects():
    return [{"slug": p.slug, "title": p.title, "hasVideo": p.video.is_file(), "opened": p.timeline.is_file(), "editable": importer.importable(p),
             "seconds": media.probe(p.video)["seconds"] if p.video.is_file() else None} for p in projects()]


@app.post("/api/projects/{slug}/open")
def open_project(slug: str):
    """Everything the editor needs. The first time, it imports the project's sounds."""
    p = project(slug)
    info = media.probe(p.video)
    if not p.timeline.is_file():
        importer.create(p, info["seconds"])
    data = p.timeline.read_bytes()
    store.remember(p, data)
    try:
        t = cues.Timeline.model_validate_json(data)
    except ValidationError as e:
        raise importer.ImportFailed(f"sfx_timeline.json is damaged: {e.errors()[0]['msg']}")
    cuts = read_json(p.cuts, {}).get("cuts", [])
    words = [{"w": w["w"], "s": w["s"], "e": w["e"]} for w in read_json(p.words, [])]
    changed = bool(t.importedFrom) and p.sound_py.is_file() and hashlib.sha256(p.sound_py.read_bytes()).hexdigest() != t.importedFrom
    return {"slug": slug, "title": p.title, "timeline": t.model_dump(), "etag": cues.etag(data), "video": info, "cuts": cuts, "words": words, "sourceChanged": changed}


@app.put("/api/projects/{slug}/timeline")
def save_timeline(slug: str, timeline: cues.Timeline, if_match: Annotated[str, Header()]):
    p = project(slug)
    for c in timeline.cues:
        cues.source_file(p, c.source)                     # a missing sound fails here, not in the middle of an export
    return {"etag": store.save(p, timeline, if_match)}


@app.get("/api/projects/{slug}/original")
def original(slug: str):
    """The timeline as it was the first time the Studio saw this project."""
    return Response(store.first(project(slug)), media_type="application/json")


@app.get("/api/projects/{slug}/base.wav")
def base(slug: str):
    p = project(slug)
    f = cues.base_file(p, cues.load(p))
    if not f or not f.is_file():
        raise NotFound("this project has no voice")
    return FileResponse(f, media_type="audio/wav", headers={"Cache-Control": "no-cache"})


@app.get("/api/projects/{slug}/speech")
def speech(slug: str):
    """Where the voice is speaking, 0..1, 100 values a second: the curve the mixer ducks with."""
    p = project(slug)
    t = cues.load(p)
    f = cues.base_file(p, t)
    if not f:
        return []
    env = sfx._envelope(sfx.decode(f, cues.SR) * t.voice.gain, cues.SR)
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


@app.post("/api/projects/{slug}/preview")
def make_preview(slug: str):
    p = project(slug)
    return jobs.start(f"preview {slug}", lambda: f"/api/projects/{slug}/preview.mp4?v={media.preview(p).stem[-16:]}")


@app.get("/api/projects/{slug}/preview.mp4")
def preview_file(slug: str):
    f = media._cached(project(slug), ".mp4")
    if not f.is_file():
        raise NotFound("the preview is not ready")
    return FileResponse(f, media_type="video/mp4")


@app.post("/api/projects/{slug}/export")
def export(slug: str, if_match: Annotated[str, Header()]):
    """Export the saved timeline. If-Match makes sure it is the one on screen."""
    p = project(slug)
    data = p.timeline.read_bytes() if p.timeline.is_file() else b""
    if cues.etag(data) != if_match:
        raise store.Conflict("this project was changed somewhere else since you opened it")
    t = cues.Timeline.model_validate_json(data)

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


@app.get("/api/jobs/{job_id}")
def job(job_id: int):
    j = jobs.get(job_id)
    if not j:
        raise NotFound("the app was restarted while this was running")
    return j


@app.get("/api/sounds")
def sounds():
    made = sorted(sfx.CACHE.glob("*.mp3"), key=lambda f: -f.stat().st_mtime) if sfx.CACHE.is_dir() else []
    return {"mc": sfx._all_sounds(), "el": [f.name for f in made], "canGenerate": bool(os.environ.get("ELEVENLABS_API_KEY", "").strip())}


@app.get("/api/sounds/file")
def sound_file(kind: str, path: str):
    if kind not in ("mc", "el"):
        raise NotFound("unknown kind of sound")
    return FileResponse(inside(sfx.SOUNDS if kind == "mc" else sfx.CACHE, path), headers={"Cache-Control": "private, max-age=3600"})


@app.post("/api/sounds/generate")
def generate(prompt: Annotated[str, Body(min_length=3, max_length=450)], seconds: Annotated[float, Body(ge=0.5, le=30)], confirmed: Annotated[bool, Body()] = False):
    """A new ElevenLabs effect. Costs credits, so the caller must say the user agreed."""
    if not confirmed:
        return JSONResponse({"error": "generating costs ElevenLabs credits and was not confirmed"}, 400)
    prompt = " ".join(prompt.split())

    def work():
        sfx.elevenlabs_sfx(prompt, duration_seconds=seconds)
        return {"kind": "el", "file": sfx.elevenlabs_cache_path(prompt, seconds).name, "prompt": prompt}
    return jobs.start(f"generate {seconds} {prompt}", work)


dist = HOME / "web/dist"
if dist.is_dir():
    app.mount("/", StaticFiles(directory=dist, html=True))


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
