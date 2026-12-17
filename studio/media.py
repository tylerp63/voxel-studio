"""ffmpeg work: the light preview copy, poster, and export. Every result is written to a temp name and then renamed."""
from __future__ import annotations

import functools, json, os, re, subprocess, tempfile, threading, time
from pathlib import Path

from . import cues, jobs
from .paths import DATA, NotFound, Project


class MediaError(Exception):
    pass


def ffmpeg(args: list, out: Path, frame=None) -> Path:
    """frame(n) is called with the number of frames written so far."""
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f"{out.stem}.tmp{os.getpid()}{out.suffix}")
    with tempfile.TemporaryFile() as errors:
        run = subprocess.Popen(["ffmpeg", "-y", "-v", "error", "-nostdin", "-progress", "pipe:1", *map(str, args), str(tmp)], stdout=subprocess.PIPE, stderr=errors)
        for line in run.stdout:
            if frame and line.startswith(b"frame="):
                frame(int(line[6:]))
        if run.wait():
            errors.seek(0)
            tmp.unlink(missing_ok=True)
            raise MediaError("ffmpeg: " + errors.read().decode(errors="replace").strip()[-300:])
    os.replace(tmp, out)
    return out


@functools.lru_cache(maxsize=64)
def _probe(path: str, _mtime: int) -> dict:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate,nb_frames,duration", "-of", "json", path], capture_output=True, text=True)
    streams = json.loads(r.stdout or "{}").get("streams")
    if not streams:
        raise MediaError(f"not a readable video: {path}")
    s = streams[0]
    try:
        a, b = s["r_frame_rate"].split("/")
        info = {"width": s["width"], "height": s["height"], "fps": int(a) / int(b), "frames": int(s["nb_frames"]), "seconds": float(s["duration"])}
        if info["frames"] < 1:
            raise ValueError
        return info
    except (KeyError, ValueError, ZeroDivisionError):
        raise MediaError(f"not a finished video: {path}")


def probe(path: Path) -> dict:
    if not path.is_file():
        raise NotFound("this project has no finished video yet")
    return _probe(str(path), path.stat().st_mtime_ns)


def _cached(p: Project, suffix: str) -> Path:
    st = p.video.stat()
    return DATA / "previews" / f"{p.slug}-{st.st_size:x}-{st.st_mtime_ns:x}{suffix}"


SMALL = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-g", "10", "-bf", "0", "-movflags", "+faststart"]


def preview_path(p: Project, clean: bool, shots: list) -> Path:
    if not clean and not shots:
        return _cached(p, ".mp4")
    st = picture.base_video(p, clean).stat()
    key = cues.etag(repr((st.st_size, st.st_mtime_ns, [(s.start, s.end, s.file) for s in shots])).encode())
    return _cached(p, f"-{key}.mp4")


def preview(p: Project, t: cues.Timeline) -> Path:
    """540p, 30 fps, a keyframe every 10 frames so scrubbing is instant. CPU only: never competes with a 3D render.
    Re-rendered shots are in it. Captions, zooms and cuts are drawn live by the editor."""
    total = probe(p.video)["frames"]
    out = preview_path(p, t.captions is not None, picture.used_shots(t))
    if out.exists():
        return out
    inputs, graph, label = picture.splice(p, t)
    graph.append(f"[{label}]fps=30,scale=540:-2:flags=fast_bilinear,format=yuv420p[v]")
    return ffmpeg([*(x for f in inputs for x in ("-i", f)), "-filter_complex", ";".join(graph), "-map", "[v]", *SMALL], out, lambda n: jobs.report("Preparing the picture", n * 2 / total))


_posters = threading.Lock()


def poster(p: Project) -> Path:
    probe(p.video)
    out = _cached(p, ".jpg")
    with _posters:                                       # two tabs may ask for the same one at once
        return out if out.exists() else ffmpeg(["-ss", "1", "-i", p.video, "-frames:v", "1", "-vf", "scale=270:-2"], out)


def export_name(p: Project) -> Path:
    title = re.sub(r'[<>:"/|?*]|[\\]', "", p.title).strip()
    stamp = time.strftime("%Y-%m-%d %H%M")
    n = 1
    while (f := p.exports / f"{title} (Studio {stamp}{f' {n}' if n > 1 else ''}).mp4").exists():
        n += 1
    return f


def export(p: Project, t: cues.Timeline) -> Path:
    """Never replaces an earlier export. Without picture edits the original picture is copied, not compressed again."""
    if not picture.changed(t):
        return finish(p, t, export_name(p))
    return finish(p, t, export_name(p), edited=True)


def check_copy(p: Project, t: cues.Timeline) -> Path:
    """A quick small version of the export, with everything the live preview can only approximate. One is kept per project."""
    return finish(p, t, DATA / "checks" / f"{p.slug}.mp4", edited=True, small=True)


def finish(p: Project, t: cues.Timeline, out: Path, edited: bool = False, small: bool = False) -> Path:
    want = probe(p.video)
    wav = DATA / "mixes" / f"{p.slug}-{os.getpid()}-{time.time_ns()}.wav"
    try:
        jobs.report("Mixing the sound")
        cues.render(p, t, wav)
        if edited:
            return picture.make(p, t, wav, out, small)
        ffmpeg(["-i", p.video, "-i", wav, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-af", "apad", "-c:a", "aac", "-b:a", "320k", "-shortest", "-movflags", "+faststart"], out)
    finally:
        wav.unlink(missing_ok=True)
    got = probe(out)
    if got["frames"] != want["frames"]:
        out.unlink()
        raise MediaError(f"the export has {got['frames']} frames instead of {want['frames']}")
    return out


from . import picture  # noqa: E402  it needs the names above
