"""One shot of a finished video, rendered again by the Minecraft engine. This is the only part that uses the graphics card."""
from __future__ import annotations

import json, os, re, subprocess, time
from pathlib import Path

from . import jobs, media, picture
from .paths import DATA, ENGINE, HOME, NotFound, Project


class CannotRender(Exception):
    pass


def listed(p: Project) -> list[dict]:
    """The shots, in frames of the finished video (end not included). Empty when the plan does not match the video."""
    if not p.plan.is_file() or not p.video.is_file():
        return []
    plan, info = json.loads(p.plan.read_text(encoding="utf-8")), media.probe(p.video)
    k = info["fps"] / (plan.get("fps") or 30)
    shots = sorted(plan.get("shots", []), key=lambda s: s["startFrame"])
    starts = [round(s["startFrame"] * k) for s in shots]
    if not shots or starts[0] != 0 or starts[-1] >= info["frames"] or "endFrame" not in shots[-1] or abs(round(shots[-1]["endFrame"] * k) - info["frames"]) > k:
        return []
    return [{"start": a, "end": b, "text": s.get("narrationText") or ""} for a, b, s in zip(starts, [*starts[1:], info["frames"]], shots)]


def cuts(p: Project, fps: float) -> list[float]:
    """Where each shot starts, in timeline frames."""
    if p.cuts.is_file():
        return json.loads(p.cuts.read_text(encoding="utf-8")).get("cuts", [])
    return [round(x["start"] / media.probe(p.video)["fps"] * fps) for x in listed(p)]


QUIET = {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}


def busy() -> str | None:
    """Why a render should not start now. VoxelCut, a game or another AI tool may be using the card."""
    try:
        ps = subprocess.run(["powershell", "-NoProfile", "-Command", "Get-CimInstance Win32_Process -Filter \"name='node.exe'\" | ForEach-Object CommandLine"], capture_output=True, text=True, timeout=30, **QUIET).stdout
        if re.search(r"render_final|render_shot|remotion(\.js)?[\"']?\s+(render|still)|render\w*\.mjs", ps or ""):
            return "Another video is being rendered right now (probably VoxelCut). Try again when it is done."
        use, memory = [], 0
        for _ in range(4):
            r = subprocess.run(["nvidia-smi", "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=15, **QUIET)
            a, b = r.stdout.splitlines()[0].split(",")
            use.append(int(a))
            memory = int(b)
            time.sleep(0.4)
    except (OSError, ValueError, IndexError, subprocess.TimeoutExpired):
        return None                                     # no NVIDIA tools: nothing to check with
    if sorted(use)[1] > 40 or memory > 9000:
        return f"The graphics card is busy ({sorted(use)[1]}% in use). Close the game or app that uses it, then try again."
    return None


def _node(args: list, line) -> None:
    """Run an engine script to its end. line(text) sees everything it prints."""
    tail: list[str] = []
    run = subprocess.Popen(["node", *map(str, args)], cwd=ENGINE, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, encoding="utf-8", errors="replace", env={k: v for k, v in os.environ.items() if k != "ELEVENLABS_API_KEY"}, **QUIET)
    for text in run.stdout:
        tail = [*tail, text.strip()][-12:]
        line(text.strip())
    if run.wait():
        raise CannotRender("The render failed: " + " ".join(x for x in tail if x)[-400:])


def _check(p: Project) -> None:
    if why := busy():
        raise CannotRender(why)


def render(p: Project, start: int, end: int, clean: bool) -> dict:
    """Frames start..end as the project's scene is now, at the quality of the finished video."""
    if not any(s["start"] == start and s["end"] == end for s in listed(p)):
        raise CannotRender("The scene's shots no longer line up with the finished video, so a new one would not fit.")
    info = media.probe(p.video)
    jobs.report("Checking the graphics card")
    _check(p)
    name = f"{start:05d}-{end:05d}{'-clean' if clean else ''}-{time.strftime('%m%d%H%M%S')}.mp4"
    out = DATA / "shots" / p.slug / name
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".part.mp4")

    def line(text: str) -> None:
        if m := re.fullmatch(r"progress ([\d.]+)", text):
            jobs.report("Rendering the shot", float(m[1]))
    jobs.report("Loading the Minecraft scene")
    try:
        _node([HOME / "studio/render_shot.mjs", ENGINE, p.slug, p.plan.parent, start, end - 1, info["frames"], info["width"], int(clean), tmp], line)
        got = media.probe(tmp)
        if (got["frames"], got["width"], got["height"]) != (end - start, info["width"], info["height"]):
            raise CannotRender(f"The new shot came out with {got['frames']} frames instead of {end - start}.")
        os.replace(tmp, out)
    finally:
        tmp.unlink(missing_ok=True)
    return {"start": start, "end": end, "clean": clean, "file": name}


def make_clean(p: Project) -> dict:
    """The whole video once more without captions, with the engine's own renderer, next to the finished one."""
    want = media.probe(p.video)["frames"]
    old = picture.outdated(p)
    if p.clean.is_file() and media.probe(p.clean)["frames"] == want and not old:
        return {"ok": True}
    jobs.report("Checking the graphics card")
    _check(p)
    for c in old:
        c.unlink(missing_ok=True)                           # the engine keeps every part that has the right length
    done = [0]

    def line(text: str) -> None:
        if m := re.match(r"(\d+)-(\d+) (kept|ok=1)", text):
            done[0] += int(m[2]) - int(m[1]) + 1
            jobs.report("Rendering without captions", done[0] / want)
    jobs.report("Rendering without captions", 0)
    _node([ENGINE / "scripts/mcshort/render_final.mjs", p.slug, p.title, "--no-captions", "--dir", p.clean.parents[1]], line)
    if not p.clean.is_file() or media.probe(p.clean)["frames"] != want:
        raise CannotRender("The caption-free copy does not have the same length as the finished video.")
    return {"ok": True}
