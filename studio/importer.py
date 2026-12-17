"""sound.py -> sound timeline, one way.

sound.py is a free-form script, so it is run (in its own process, with the mixer stubbed and no API key) and watched.
A sound becomes editable only when its recovered settings rebuild exactly the audio the script made. Anything else is kept
as a fixed clip, so the imported mix always matches the original.
"""
from __future__ import annotations

import hashlib, json, os, subprocess, sys, tempfile, wave
from pathlib import Path

import numpy as np

from .cues import SR, Cue, ClipSource, ElSource, McSource, Shape, Timeline, Voice, dumps, peak_scale, shape_audio, write_atomic
from .paths import HOME, Project, project, sfx


class ImportFailed(Exception):
    pass


class _Captured(Exception):
    pass


def importable(p: Project) -> bool:
    """Only a script that hands its sounds to the engine's mixer can be watched; others would write files when run."""
    if not p.sound_py.is_file():
        return False
    src = p.sound_py.read_text(encoding="utf-8", errors="replace")
    return "import sfx" in src and "sfx.mix_audio(" in src


def _watch(p: Project) -> tuple[list[dict], list[tuple[dict | None, dict]], dict]:
    """Run sound.py up to its mix_audio call: its events, the settings of each add() call, and the mix settings."""
    sources: dict[int, tuple] = {}
    adds, got = [], {}
    load_mc, load_el = sfx.load_mc_sfx, sfx.elevenlabs_sfx

    def keep(audio, source):
        sources[id(audio)] = (audio, source)            # holding the array keeps its id unique
        return audio

    def mc(rel, *a, **k):
        plain = not a and not k
        return keep(load_mc(rel, *a, **k), McSource(kind="mc", path=sfx.resolve_mc_sfx(rel).relative_to(sfx.SOUNDS).as_posix()) if plain else None)

    def el(prompt, duration_seconds=None, prompt_influence=0.3, sr=SR, gain=1.0, loop=False, model_id=None):
        f = sfx.elevenlabs_cache_path(prompt, duration_seconds, prompt_influence, loop, model_id)
        if not f.exists():
            raise ImportFailed(f"the sound {prompt!r} is not saved on this PC, and importing never spends credits")
        audio = load_el(prompt, duration_seconds, prompt_influence, sr, gain, loop, model_id)
        return keep(audio, ElSource(kind="el", file=f.name, prompt=prompt) if sr == SR and gain == 1.0 else None)

    def mix(voice, events, out, **k):
        got.update(voice=voice, events=events, kw=k)
        raise _Captured

    def watch_add(frame, event, _arg):
        if event == "call" and frame.f_code.co_name == "add" and frame.f_code.co_filename == str(p.sound_py):
            v = dict(frame.f_locals)
            adds.append((sources.get(id(v.get("clip")), (None, None))[1], v))

    sfx.load_mc_sfx, sfx.elevenlabs_sfx, sfx.mix_audio = mc, el, mix
    code = compile(p.sound_py.read_text(encoding="utf-8"), str(p.sound_py), "exec")
    sys.setprofile(watch_add)
    try:
        exec(code, {"__name__": "__main__", "__file__": str(p.sound_py)})
    except _Captured:
        pass
    finally:
        sys.setprofile(None)
    if not got:
        raise ImportFailed("sound.py finished without mixing anything")
    return got["events"], adds, got


def _recover(p: Project, source, v: dict, audio: np.ndarray) -> dict | None:
    """The cue settings for one add() call, or None when they do not rebuild this exact audio."""
    if source is None:
        return None
    try:
        s = Shape(source=source, pitch=v["pitch"], dur=v["dur"], fadeIn=v["a"], fadeOut=v["r"], muffle=v.get("muffle", 0))
        level = float(v["level"])
    except (KeyError, ValueError):
        return None
    return {**s.model_dump(), "level": level} if np.array_equal(peak_scale(shape_audio(p, s), level), audio) else None


def _write_clip(path: Path, x: np.ndarray) -> None:
    """32-bit float WAV: finer than the 16-bit mix it ends up in."""
    raw = subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "f64le", "-ar", str(SR), "-ac", "1", "-i", "-", "-c:a", "pcm_f32le", str(path)],
                         input=x.astype("<f8").tobytes(), capture_output=True)
    if raw.returncode:
        raise ImportFailed(raw.stderr.decode(errors="replace")[-300:])


def assign_lanes(cues: list[Cue], ends: list[float]) -> list[Cue]:
    """Stack sounds that overlap. Minecraft, generated and fixed sounds get separate groups of lanes."""
    out, base = {}, 0
    for kind in ("mc", "el", "clip"):
        free: list[float] = []
        for c, end in sorted(((c, e) for c, e in zip(cues, ends) if c.source.kind == kind), key=lambda t: t[0].frame):
            lane = next((i for i, f in enumerate(free) if f <= c.frame), len(free))
            free[lane:lane + 1] = [end]
            out[c.id] = c.model_copy(update={"lane": min(60, base + lane)})
        base += len(free)
    return [out[c.id] for c in cues]


def import_sound_py(p: Project, clips_dir: Path) -> Timeline:
    events, adds, got = _watch(p)
    kw = got["kw"]
    if kw.get("sr", SR) != SR or kw.get("sfx_gain", 1.0) != 1.0 or not kw.get("duration_sec"):
        raise ImportFailed("this sound.py uses mixer settings the Studio does not know")
    if got["voice"] and Path(got["voice"]).resolve() != p.voice.resolve():
        raise ImportFailed("this sound.py uses a voice file other than audio/vo.wav")
    fps = float(kw.get("fps", 30))
    cues, ends = [], []
    for i, ev in enumerate(events):
        audio = np.asarray(ev["audio"], dtype=np.float64) if "audio" in ev else None
        if audio is None:
            raise ImportFailed("this sound.py passes sounds in a way the Studio does not know yet")
        audio = sfx._repitch(audio, ev.get("pitch", 1.0)) * ev.get("gain", 1.0)
        duck = ev.get("duck", False)
        place = {"id": f"s{i + 1:03d}", "frame": float(ev["frame"] if "frame" in ev else ev["sec"] * fps),
                 "duck": 0.5 if duck is True else (float(duck) if duck else 1.0)}
        source, v = adds[i] if i < len(adds) else (None, {})
        found = _recover(p, source, v, audio)
        if found is None:
            name = f"{place['id']}-{hashlib.sha256(audio.tobytes()).hexdigest()[:10]}.wav"
            clips_dir.mkdir(parents=True, exist_ok=True)
            _write_clip(clips_dir / name, audio)
            label = getattr(source, "prompt", "") or getattr(source, "path", "") or ("Music or long bed" if len(audio) > 10 * SR else "Fixed sound")
            found = {"source": ClipSource(kind="clip", file=name, label=label), "fadeIn": 0, "fadeOut": 0,
                     "level": min(20.0, float(np.abs(audio).max()) if len(audio) else 0.0)}
        cues.append(Cue(**found, **place))
        ends.append(place["frame"] + len(audio) / SR * fps)
    return Timeline(fps=fps, frames=round(kw["duration_sec"] * fps), voice=Voice(kind="voice" if got["voice"] else "none", gain=float(kw.get("voice_gain", 1.0))),
                    cues=assign_lanes(cues, ends), importedFrom=hashlib.sha256(p.sound_py.read_bytes()).hexdigest())


def locked(p: Project, seconds: float) -> Timeline:
    """A project whose sounds cannot be split: start from its finished mix, or its bare voice."""
    kind = "lockedMix" if p.old_mix.is_file() else "voice" if p.voice.is_file() else "none"
    gain = 1.0
    if kind == "voice":
        gain = min(20.0, 0.89 / max(1e-6, float(np.abs(sfx.decode(p.voice, SR)).max())))
    return Timeline(frames=max(1, round(seconds * 30)), voice=Voice(kind=kind, gain=gain), cues=[])


def create(p: Project, seconds: float) -> Timeline:
    """Import into a new sfx_timeline.json. An existing one is never replaced."""
    if importable(p):
        env = {k: v for k, v in os.environ.items() if k != "ELEVENLABS_API_KEY"}
        r = subprocess.run([sys.executable, "-B", "-m", "studio.importer", p.slug], cwd=HOME, env=env, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
        if r.returncode:
            raise ImportFailed((r.stderr.strip().splitlines() or ["the import stopped without a message"])[-1][:400])
        t = Timeline.model_validate_json(r.stdout.strip().splitlines()[-1])
    else:
        t = locked(p, seconds)
    if not p.timeline.exists():
        write_atomic(p.timeline, dumps(t))
    return t


if __name__ == "__main__":
    pr = project(sys.argv[1])
    real, sys.stdout = sys.stdout, sys.stderr            # whatever sound.py prints must not mix with the result
    result = import_sound_py(pr, pr.clips)
    real.reconfigure(encoding="utf-8")
    print(json.dumps(result.model_dump()), file=real)
