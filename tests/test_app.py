"""The server as the browser uses it, on the smallest copy of a project that still works."""
import json, shutil, subprocess, time

import numpy as np
import pytest
from fastapi.testclient import TestClient

from studio import cues, importer, media, paths
from studio.app import app
from studio.paths import Project, sfx

SLUG = "tiny-test"


@pytest.fixture
def web(monkeypatch, tmp_path):
    """A two second project with one Minecraft sound, in a throwaway engine folder."""
    monkeypatch.setattr(paths, "ENGINE", tmp_path)
    p = Project(SLUG)
    (p.dir / "audio").mkdir(parents=True)
    p.video.parent.mkdir(parents=True)
    run = lambda *a: subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, a)], check=True)
    run("-f", "lavfi", "-i", "testsrc=s=270x480:r=60:d=2", "-pix_fmt", "yuv420p", p.video)
    run("-f", "lavfi", "-i", "sine=f=200:d=1.8", "-af", "volume=0.5", "-ar", "48000", p.voice)
    t = cues.Timeline(frames=60, voice=cues.Voice(kind="voice"), cues=[cues.Cue(id="a", frame=10, source={"kind": "mc", "path": sfx._all_sounds()[0]})])
    cues.write_atomic(p.timeline, cues.dumps(t))
    with TestClient(app, base_url="http://127.0.0.1:4310") as c:
        c.p = p
        yield c


def wait(web, r):
    assert r.status_code == 200, r.text
    for _ in range(200):
        j = web.get(f"/api/jobs/{r.json()['id']}").json()
        if j["state"] in ("done", "failed"):
            return j
        time.sleep(0.05)
    raise AssertionError("job never finished")


def opened(web):
    return web.post(f"/api/projects/{SLUG}/open").json()


def test_save_then_export_keeps_the_picture_and_every_earlier_export(web):
    o = opened(web)
    t = o["timeline"]
    t["cues"][0] |= {"frame": 20, "level": 0.9}
    tag = web.put(f"/api/projects/{SLUG}/timeline", json=t, headers={"If-Match": o["etag"]}).json()["etag"]
    assert opened(web)["timeline"]["cues"][0]["frame"] == 20
    a, b = (wait(web, web.post(f"/api/projects/{SLUG}/export", headers={"If-Match": tag}))["result"] for _ in range(2))
    assert a["path"] != b["path"]
    md5 = lambda f: subprocess.run(["ffmpeg", "-v", "error", "-i", str(f), "-map", "0:v", "-c", "copy", "-f", "md5", "-"], capture_output=True).stdout
    assert md5(a["path"]) == md5(b["path"]) == md5(web.p.video)
    out = sfx.decode(a["path"])
    assert abs(len(out) / cues.SR - 2) < 0.05 and np.abs(out).max() > 0.3


def test_a_change_made_elsewhere_is_never_overwritten(web):
    o = opened(web)
    theirs = json.loads(web.p.timeline.read_text()) | {"fps": 25}
    web.p.timeline.write_text(json.dumps(theirs))
    r = web.put(f"/api/projects/{SLUG}/timeline", json=o["timeline"], headers={"If-Match": o["etag"]})
    assert r.status_code == 409
    assert web.post(f"/api/projects/{SLUG}/export", headers={"If-Match": o["etag"]}).status_code == 409
    assert json.loads(web.p.timeline.read_text())["fps"] == 25


def test_the_first_version_can_always_be_read_back(web):
    o = opened(web)
    web.put(f"/api/projects/{SLUG}/timeline", json=o["timeline"] | {"cues": []}, headers={"If-Match": o["etag"]})
    assert web.get(f"/api/projects/{SLUG}/original").json() == o["timeline"]


@pytest.mark.parametrize("bad", [{"kind": "mc", "path": "../../package.json"}, {"kind": "mc", "path": "nope.ogg"}, {"kind": "clip", "file": "../vo.wav"}])
def test_a_sound_outside_the_library_is_refused(web, bad):
    o = opened(web)
    o["timeline"]["cues"][0]["source"] = bad
    assert web.put(f"/api/projects/{SLUG}/timeline", json=o["timeline"], headers={"If-Match": o["etag"]}).status_code == 404
    shape = json.dumps({"source": bad})
    assert web.get(f"/api/projects/{SLUG}/cue.wav", params={"shape": shape}).status_code == 404
    assert web.get("/api/sounds/file", params={"kind": "mc", "path": "../../package.json"}).status_code == 404


def test_other_websites_cannot_use_the_app(web):
    for origin in ("https://evil.example", "null", "http://localhost:9999"):
        assert web.post(f"/api/projects/{SLUG}/open", headers={"Origin": origin}).status_code == 403
    assert web.post(f"/api/projects/{SLUG}/open", headers={"Origin": "http://127.0.0.1:4310"}).status_code == 200
    assert web.get("/api/projects", headers={"Host": "evil.example"}).status_code == 400


def test_generating_a_sound_needs_a_yes(web, monkeypatch):
    spent = []
    monkeypatch.setattr(sfx, "elevenlabs_sfx", lambda prompt, **k: spent.append(prompt))
    ask = {"prompt": "big stone thud", "seconds": 1}
    assert web.post("/api/sounds/generate", json=ask).status_code == 400 and not spent
    assert wait(web, web.post("/api/sounds/generate", json=ask | {"confirmed": True}))["state"] == "done" and spent == ["big stone thud"]


def test_a_single_sound_matches_the_export(web):
    """What the editor plays for one sound is what the exporter puts in the mix."""
    t = cues.load(web.p)
    c = t.cues[0].model_copy(update={"pitch": 1.4, "dur": 0.3, "duck": 1, "level": 0.5, "frame": 0})
    shape = cues.Shape(**{k: getattr(c, k) for k in cues.Shape.model_fields}).model_dump_json()
    f = web.p.dir / "one.wav"
    f.write_bytes(web.get(f"/api/projects/{SLUG}/cue.wav", params={"shape": shape}).content)
    one = sfx.decode(f) * 0.5
    mix = sfx.decode(cues.render(web.p, t.model_copy(update={"voice": cues.Voice(kind="none"), "cues": [c]}), web.p.dir / "mix.wav"))
    assert np.abs(mix[: len(one)] - one).max() < 2e-4 and not mix[len(one):].any()


def test_a_finished_mix_is_exported_unchanged(web):
    web.p.old_mix.parent.mkdir(parents=True)
    shutil.copy(web.p.voice, web.p.old_mix)
    t = importer.locked(web.p, 2)
    assert cues.render(web.p, t, web.p.dir / "m.wav").read_bytes() == web.p.old_mix.read_bytes()


def test_the_preview_is_small_and_made_once(web):
    url = wait(web, web.post(f"/api/projects/{SLUG}/preview"))["result"]
    assert web.get(url, headers={"Range": "bytes=0-99"}).status_code == 206
    f = media.preview(web.p)
    stamp = f.stat().st_mtime_ns
    assert media.preview(web.p).stat().st_mtime_ns == stamp and media.probe(f)["width"] == 540
