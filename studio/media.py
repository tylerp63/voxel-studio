"""ffmpeg work: the light preview copy, poster, and export. Every result is written to a temp name and then renamed."""
from __future__ import annotations

import functools, json, os, re, subprocess, time
from pathlib import Path

from . import cues
from .paths import DATA, NotFound, Project


class MediaError(Exception):
    pass


def ffmpeg(args: list, out: Path) -> Path:
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f"{out.stem}.tmp{os.getpid()}{out.suffix}")
    r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-nostdin", *map(str, args), str(tmp)], capture_output=True)
    if r.returncode:
        tmp.unlink(missing_ok=True)
        raise MediaError("ffmpeg: " + r.stderr.decode(errors="replace").strip()[-300:])
    os.replace(tmp, out)
    return out


@functools.lru_cache(maxsize=64)
def _probe(path: str, _mtime: int) -> dict:
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,r_frame_rate,nb_frames,duration", "-of", "json", path], capture_output=True, text=True)
    streams = json.loads(r.stdout or "{}").get("streams")
    if not streams:
        raise MediaError(f"not a readable video: {path}")
    s = streams[0]
    a, b = s["r_frame_rate"].split("/")
    return {"width": s["width"], "height": s["height"], "fps": int(a) / int(b), "frames": int(s.get("nb_frames", 0)), "seconds": float(s["duration"])}


def probe(path: Path) -> dict:
    if not path.is_file():
        raise NotFound("this project has no finished video yet")
    return _probe(str(path), path.stat().st_mtime_ns)


def _cached(p: Project, suffix: str) -> Path:
    st = p.video.stat()
    return DATA / "previews" / f"{p.slug}-{st.st_size:x}-{st.st_mtime_ns:x}{suffix}"


def preview(p: Project) -> Path:
    """540p, 30 fps, a keyframe every 10 frames so scrubbing is instant. CPU only: never competes with a 3D render."""
    probe(p.video)
    out = _cached(p, ".mp4")
    return out if out.exists() else ffmpeg(["-i", p.video, "-map", "0:v:0", "-vf", "fps=30,scale=540:-2:flags=fast_bilinear,format=yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-g", "10", "-bf", "0", "-movflags", "+faststart"], out)


def poster(p: Project) -> Path:
    probe(p.video)
    out = _cached(p, ".jpg")
    return out if out.exists() else ffmpeg(["-ss", "1", "-i", p.video, "-frames:v", "1", "-vf", "scale=270:-2"], out)


def export_name(p: Project) -> Path:
    title = re.sub(r'[<>:"/|?*]|[\\]', "", p.title).strip()
    stamp = time.strftime("%Y-%m-%d %H%M")
    n = 1
    while (f := p.exports / f"{title} (Studio {stamp}{f' {n}' if n > 1 else ''}).mp4").exists():
        n += 1
    return f


def export(p: Project, t: cues.Timeline) -> Path:
    """New sound on the untouched picture. Never replaces an earlier export."""
    want = probe(p.video)
    wav = DATA / "mixes" / f"{p.slug}-{os.getpid()}-{time.time_ns()}.wav"
    try:
        cues.render(p, t, wav)
        out = ffmpeg(["-i", p.video, "-i", wav, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-af", "apad", "-c:a", "aac", "-b:a", "320k", "-shortest", "-movflags", "+faststart"], export_name(p))
    finally:
        wav.unlink(missing_ok=True)
    got = probe(out)
    if got["frames"] != want["frames"]:
        raise MediaError(f"the export has {got['frames']} frames instead of {want['frames']}")
    return out
