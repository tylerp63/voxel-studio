"""The edited picture: re-rendered shots, zooms, shakes, captions, cuts and speed changes, in one ffmpeg run."""
from __future__ import annotations

import os, subprocess, tempfile, threading
from pathlib import Path

from . import jobs, media, pace
from .captions import Band
from .cues import Effect, Timeline
from .paths import DATA, NotFound, Project, inside

EASE = 0.25    # seconds a zoom takes to go in, and to come back


def used_shots(t: Timeline) -> list:
    """Only the ones made the way the picture is shown now: with the captions in it, or without."""
    return sorted((s for s in t.shots if s.clean == (t.captions is not None)), key=lambda s: s.start)


def outdated(p: Project) -> list[Path]:
    """Parts of the caption-free copy that are older than the same part of the finished video, or missing."""
    parts = [(f, p.clean.parent / f.name) for f in p.video.parent.glob("*-*.mp4")]
    return [c for f, c in parts if not c.is_file() or c.stat().st_mtime < f.stat().st_mtime]


def base_video(p: Project, clean: bool) -> Path:
    if not clean:
        return p.video
    if not p.clean.is_file() or media.probe(p.clean)["frames"] != media.probe(p.video)["frames"] or outdated(p):
        raise NotFound("editable captions need a caption-free copy of this video first")
    return p.clean


def shot_file(p: Project, s) -> Path:
    return inside(DATA / "shots" / p.slug, s.file)


def changed(t: Timeline) -> bool:
    return bool(t.captions or used_shots(t) or t.effects or any(x.rate != 1 for x in t.pace))


def splice(p: Project, t: Timeline) -> tuple[list[Path], list[str], str]:
    """Inputs, filters, and the label of the whole picture with the new shots in place."""
    base, shots = base_video(p, t.captions is not None), used_shots(t)
    total, fps = media.probe(base)["frames"], media.probe(base)["fps"]
    if not shots:
        return [base], [], "0:v"
    inputs, gaps, here = [base], [], 0
    for s in shots:
        f = shot_file(p, s)
        if s.end > total or media.probe(f)["frames"] != s.end - s.start:
            raise media.MediaError("a re-rendered shot no longer fits this video: remove it or render it again")
        gaps.append((here, s.start))
        inputs.append(f)
        here = s.end
    gaps.append((here, total))
    keep = [(i, a, b) for i, (a, b) in enumerate(gaps) if b > a]
    out = [f"[0:v]split={len(keep)}{''.join(f'[s{i}]' for i, _, _ in keep)}"] if keep else []
    out += [f"[s{i}]trim=start_frame={a}:end_frame={b},setpts=PTS-STARTPTS[g{i}]" for i, a, b in keep]
    out += [f"[{i + 1}:v]setpts=PTS-STARTPTS[r{i}]" for i in range(len(shots))]
    kept = {i for i, _, _ in keep}
    order = "".join((f"[g{i}]" if i in kept else "") + (f"[r{i}]" if i < len(shots) else "") for i in range(len(gaps)))
    out.append(f"{order}concat=n={len(keep) + len(shots)}:v=1,fps={fps:g},settb=1/90000[whole]")
    return inputs, out, "whole"


def effect_filter(x: Effect, fps: float, video_fps: float) -> str:
    a, b = round(x.start / fps * video_fps), round(x.end / fps * video_fps)
    n = b - a
    if x.kind == "zoom":
        e = max(1, min(EASE * video_fps, n / 2))
        k = f"clip(min((in-{a})/{e:g},({b - 1}-in)/{e:g}),0,1)"
        z, dx, dy = f"(1+{x.amount:g}*({k})*({k})*(3-2*({k})))", "0", "0"
    else:                                               # starts hard and dies away. The zoom hides the edges
        z, u = f"{1 + 2.2 * x.amount:.5f}", f"(1-(in-{a})/{n})"
        dx = f"({x.amount:g}*W*{u}*sin((in-{a})*2*PI*13/{video_fps:g}))"
        dy = f"({x.amount:g}*W*{u}*sin((in-{a})*2*PI*17/{video_fps:g}+1))"
    l, r, top, bot = f"W/2-W/2/{z}+{dx}", f"W/2+W/2/{z}+{dx}", f"H/2-H/2/{z}+{dy}", f"H/2+H/2/{z}+{dy}"
    return f"perspective=x0='{l}':y0='{top}':x1='{r}':y1='{top}':x2='{l}':y2='{bot}':x3='{r}':y3='{bot}':interpolation=cubic:eval=frame:enable='between(n,{a},{b - 1})'"


def make(p: Project, t: Timeline, wav: Path, out: Path, small: bool = False) -> Path:
    """The finished video with every edit. small: a quick 540p copy to check the result with."""
    info = media.probe(p.video)
    w, h = (540, round(540 * info["height"] / info["width"] / 2) * 2) if small else (info["width"], info["height"])
    inputs, graph, label = splice(p, t)
    clock = pace.Clock(t, info["fps"])
    frames = clock.frames if t.pace else info["frames"]
    chain = [f"scale={w}:{h}:flags=bicubic:in_range=pc:out_range=pc"] if small else []
    chain += [effect_filter(x, t.fps, info["fps"]) for x in t.effects if round(x.end / t.fps * info["fps"]) > round(x.start / t.fps * info["fps"])]
    band = Band(t.captions, w, h, info["fps"]) if t.captions else None
    n = len(inputs)
    graph.append(f"[{label}]{','.join(chain) or 'null'}[pic]")
    if band:
        graph.append(f"[{n}:v]scale=out_range=pc:out_color_matrix=bt601,format=yuva420p[text]")
        graph.append(f"[pic][text]overlay=0:{band.y}:eof_action=pass:format=yuv420[lettered]")
    tail = clock.filters() if t.pace else []
    graph.append(f"[{'lettered' if band else 'pic'}]{','.join([*tail, 'format=yuvj420p'])}[v]")
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f"{out.stem}.tmp{os.getpid()}{out.suffix}")
    args = ["ffmpeg", "-y", "-v", "error", "-progress", "pipe:1"]
    for f in inputs:
        args += ["-i", str(f)]
    if band:
        args += ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{band.w}x{band.h}", "-r", f"{info['fps']:g}", "-i", "pipe:0"]
    fd, script = tempfile.mkstemp(suffix=".txt", prefix="voxel-")          # a long edit does not fit on a Windows command line
    with os.fdopen(fd, "w") as f:
        f.write(";\n".join(graph))
    args += ["-i", str(wav), "-/filter_complex", script, "-map", "[v]", "-map", f"{n + bool(band)}:a:0", "-frames:v", str(frames),
             "-c:v", "libx264", "-preset", "veryfast" if small else "fast", "-crf", "24" if small else "16", "-color_range", "pc", "-colorspace", "bt470bg", "-video_track_timescale", "90000",
             "-af", "apad", "-c:a", "aac", "-b:a", "320k", "-shortest", "-movflags", "+faststart", str(tmp)]
    errors = tempfile.TemporaryFile()
    run = subprocess.Popen(args, stdin=subprocess.PIPE if band else subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=errors)
    broken: list[Exception] = []
    feeder = threading.Thread(target=_feed, args=(run, band, info["frames"], broken), daemon=True) if band else None
    try:
        if feeder:
            feeder.start()
        for line in run.stdout:
            if line.startswith(b"frame="):
                jobs.report("Putting the picture together", int(line[6:]) / frames)
        failed = run.wait()
        if feeder:
            feeder.join()
        if broken:
            raise media.MediaError(f"the captions could not be drawn: {broken[0]}") from broken[0]
        if failed:
            errors.seek(0)
            raise media.MediaError("ffmpeg: " + errors.read().decode(errors="replace").strip()[-400:])
        got = media.probe(tmp)["frames"]
        if got != frames:
            raise media.MediaError(f"the video has {got} frames instead of {frames}")
        os.replace(tmp, out)
    finally:
        if run.poll() is None:
            run.kill()
            run.wait()
        if feeder:
            feeder.join()
        run.stdout.close()
        errors.close()
        os.unlink(script)
        tmp.unlink(missing_ok=True)
    return out


def _feed(run: subprocess.Popen, band: Band, frames: int, broken: list[Exception]) -> None:
    for n in range(frames):
        try:
            picture = band.frame(n)
        except Exception as e:
            broken.append(e)
            run.kill()                                  # it would wait for the captions for ever
            return
        try:
            run.stdin.write(picture)
        except OSError:
            return                                      # ffmpeg stopped: its own message says why
    try:
        run.stdin.close()
    except OSError:
        pass
