"""The edited picture: re-rendered shots, zooms, shakes, captions, and the clips in their order.

One ffmpeg draws each stretch that only goes forward in the original, one after another, into the ffmpeg that writes the file.
A single graph would keep every moved clip in memory, at 5 MB a frame."""
from __future__ import annotations

import os, subprocess, tempfile, threading
from fractions import Fraction
from pathlib import Path

from . import jobs, media
from .captions import Band
from .cues import Effect, Timeline
from .paths import DATA, NotFound, Project, inside
from .track import Run, Track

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
    return bool(t.captions or used_shots(t) or t.effects or not t.plain)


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


def effect_filter(x: Effect, fps: float, video_fps: float, origin: int) -> str:
    """origin: the frame of the original video that is frame 0 here."""
    a, b = round(x.start / fps * video_fps) - origin, round(x.end / fps * video_fps) - origin
    n = b - a
    if x.kind == "zoom":
        e = max(1, min(EASE * video_fps, n / 2))
        k = f"clip(min((in-({a}))/{e:g},({b - 1}-in)/{e:g}),0,1)"
        z, dx, dy = f"(1+{x.amount:g}*({k})*({k})*(3-2*({k})))", "0", "0"
    else:                                               # starts hard and dies away. The zoom hides the edges
        z, u = f"{1 + 2.2 * x.amount:.5f}", f"(1-(in-({a}))/{n})"
        dx = f"({x.amount:g}*W*{u}*sin((in-({a}))*2*PI*13/{video_fps:g}))"
        dy = f"({x.amount:g}*W*{u}*sin((in-({a}))*2*PI*17/{video_fps:g}+1))"
    l, r, top, bot = f"W/2-W/2/{z}+{dx}", f"W/2+W/2/{z}+{dx}", f"H/2-H/2/{z}+{dy}", f"H/2+H/2/{z}+{dy}"
    return f"perspective=x0='{l}':y0='{top}':x1='{r}':y1='{top}':x2='{l}':y2='{bot}':x3='{r}':y3='{bot}':interpolation=cubic:eval=frame:enable='between(n,{a},{b - 1})'"


def clip_filters(run: Run, fades: list, origin: int) -> list[str]:
    """Only the frames this stretch shows, each at its new time, in frames from the start of the stretch."""
    when, shown, here = [], [], 0
    for p in run.parts:
        a, n, length = p.first - origin, p.frames, p.last - p.first
        inside = f"{max(a, here)},{a + length - (p is not run.parts[-1])}"     # a freeze frame and the clip after it share a frame: it just stays longer
        when.append(f"between(N,{inside})*({p.at - run.at}+ceil((N-{a})*{n}/{length}))")
        shown.append(f"between(n,{inside})*gt(ceil((n-{a}+1)*{n}/{length}),ceil((n-{a})*{n}/{length}))")
        here = a + length
    rate = Fraction(run.fps).limit_denominator(1001)
    # one frame more at the end, at the moment the stretch is over: `fps` drops the last one it gets
    out = ["tpad=stop=1:stop_mode=clone", f"settb=1/({rate})", f"setpts='{'+'.join(when)}'", f"select='{'+'.join(shown)}'", f"fps={rate}", "format=yuvj420p"]
    return out + [f"fade={kind}:{at - run.at}:{n}:enable='between(n,{at - run.at},{at - run.at + n - 1})'" for kind, at, n in fades if run.at <= at < run.at + run.frames]


def make(p: Project, t: Timeline, wav: Path, out: Path, small: bool = False) -> Path:
    """The finished video with every edit. small: a quick 540p copy to check the result with."""
    info = media.probe(p.video)
    w, h = (540, round(540 * info["height"] / info["width"] / 2) * 2) if small else (info["width"], info["height"])
    inputs, pieces, label = splice(p, t)
    track = Track(t, info["fps"], info["frames"])
    band = Band(t.captions, w, h, info["fps"]) if t.captions else None
    raw = ["-f", "rawvideo", "-pix_fmt", "yuvj420p"]
    rate = str(Fraction(info["fps"]).limit_denominator(1001))

    def graph(run: Run) -> str:
        origin = run.parts[0].first
        chain = [f"trim=start_frame={origin}:end_frame={run.parts[-1].last}", "setpts=PTS-STARTPTS"]
        chain += [f"scale={w}:{h}:flags=bicubic:in_range=pc:out_range=pc"] if small else []
        chain += [effect_filter(x, t.fps, info["fps"], origin) for x in t.effects if round(x.end / t.fps * info["fps"]) > round(x.start / t.fps * info["fps"])]
        lines = [*pieces, f"[{label}]{','.join(chain)}[pic]"]
        if band:
            lines.append(f"[{len(inputs)}:v]scale=out_range=pc:out_color_matrix=bt601,format=yuva420p[text]")
            lines.append(f"[pic][text]overlay=0:{band.y}:eof_action=pass:format=yuv420[lettered]")
        return ";\n".join([*lines, f"[{'lettered' if band else 'pic'}]{','.join(clip_filters(run, track.fades, origin))}[v]"])

    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(f"{out.stem}.tmp{os.getpid()}{out.suffix}")
    errors = tempfile.TemporaryFile()
    writer = subprocess.Popen(
        ["ffmpeg", "-y", "-v", "error", "-progress", "pipe:1", *raw, "-s", f"{w}x{h}", "-r", rate, "-i", "pipe:0", "-i", str(wav), "-map", "0:v", "-map", "1:a:0",
         "-c:v", "libx264", "-preset", "veryfast" if small else "fast", "-crf", "24" if small else "16", "-color_range", "pc", "-colorspace", "bt470bg", "-video_track_timescale", "90000",
         "-af", "apad", "-c:a", "aac", "-b:a", "320k", "-shortest", "-movflags", "+faststart", str(tmp)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=errors)
    broken: list[Exception] = []

    def draw():
        try:
            for run in track.runs:
                args = [x for f in inputs for x in ("-i", str(f))]
                if band:
                    args += ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", f"{band.w}x{band.h}", "-r", rate, "-i", "pipe:0"]
                _draw([*args, "-map", "[v]", "-frames:v", str(run.frames), *raw, "pipe:1"], graph(run), writer.stdin, band, range(run.parts[0].first, run.parts[-1].last))
        except Exception as e:
            broken.append(e)
            writer.kill()
        finally:
            try:
                writer.stdin.close()
            except OSError:
                pass

    drawing = threading.Thread(target=draw, daemon=True)
    drawing.start()
    try:
        for line in writer.stdout:
            if line.startswith(b"frame="):
                jobs.report("Putting the picture together", int(line[6:]) / track.frames)
        failed = writer.wait()
        drawing.join()
        errors.seek(0)
        said = errors.read().decode(errors="replace").strip()[-400:]
        if said and failed:                             # its own message says more than that the drawing could not go on
            raise media.MediaError("ffmpeg: " + said)
        if broken:
            raise broken[0] if isinstance(broken[0], media.MediaError) else media.MediaError(f"the picture could not be made: {broken[0]}") from broken[0]
        if failed:
            raise media.MediaError("the picture could not be written")
        got = media.probe(tmp)["frames"]
        if got != track.frames:
            raise media.MediaError(f"the video has {got} frames instead of {track.frames}")
        os.replace(tmp, out)
    finally:
        if writer.poll() is None:
            writer.kill()
            writer.wait()
        drawing.join()
        writer.stdout.close()
        errors.close()
        tmp.unlink(missing_ok=True)
    return out


def _draw(args: list[str], graph: str, into, band: Band | None, frames: range) -> None:
    """Runs one drawing ffmpeg. It writes straight into the pipe of the one that makes the file."""
    fd, script = tempfile.mkstemp(suffix=".txt", prefix="voxel-")          # a long edit does not fit on a Windows command line
    try:
        with os.fdopen(fd, "w") as f:
            f.write(graph)
        with tempfile.TemporaryFile() as errors:
            run = subprocess.Popen(["ffmpeg", "-v", "error", "-/filter_complex", script, *args], stdin=subprocess.PIPE if band else subprocess.DEVNULL, stdout=into, stderr=errors)
            try:
                for n in frames if band else ():
                    picture = band.frame(n)
                    try:
                        run.stdin.write(picture)
                    except OSError:
                        break                           # ffmpeg has all it needs, or stopped: then its own message says why
                if band:
                    try:
                        run.stdin.close()
                    except OSError:
                        pass
                failed = run.wait()
            finally:
                if run.poll() is None:
                    run.kill()                          # it would wait for the captions for ever
                    run.wait()
            if failed:
                errors.seek(0)
                raise media.MediaError("ffmpeg: " + errors.read().decode(errors="replace").strip()[-400:])
    finally:
        os.unlink(script)
