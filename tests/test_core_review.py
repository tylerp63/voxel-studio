"""Cases the core review found."""
import json, threading, time

import numpy as np
import pytest

from studio import cues, importer, media, paths
from studio.paths import sfx
from test_app import SLUG, opened, web  # noqa: F401

MC = {"kind": "mc", "path": "x.ogg"}


@pytest.fixture
def ramp(monkeypatch):
    """A one second sound whose every sample is different, so a shift is visible."""
    x = np.linspace(0.1, 0.9, cues.SR)
    monkeypatch.setattr(cues, "source_file", lambda p, s: None)
    monkeypatch.setattr(cues, "decode", lambda f: x)
    return lambda **k: cues.shape_audio(None, cues.Shape(source=MC, fadeIn=0, fadeOut=0, **k))


def test_trimming_the_start_of_a_loop_keeps_the_rest_in_time(ramp):
    whole = ramp(dur=3)
    for cut in (0.4, 1.2, 2.5):
        rest = ramp(offset=cut, dur=3 - cut)
        assert np.allclose(rest, whole[int(round(cut * cues.SR)):][: len(rest)], atol=1e-4) and abs(len(rest) - (3 - cut) * cues.SR) <= 1


def test_skipping_the_whole_sound_is_silence_not_a_pop(ramp):
    for c in ({"offset": 5}, {"offset": 0.8, "pitch": 2}, {"offset": 5, "muffle": 300}):
        x = ramp(**c)
        assert len(x) and not x.any()


def test_a_script_may_be_louder_than_full_volume(web, monkeypatch):
    web.p.sound_py.write_text("import sfx\nevents=[]\ndef add(frame, clip, level, pitch=1.0, dur=None, a=0.003, r=0.03):\n"
                              "    x=sfx._repitch(clip,pitch).copy()\n    i,j=min(len(x),int(48000*a)),min(len(x),int(48000*r))\n"
                              "    import numpy as np\n    x[:i]*=np.linspace(0,1,i); x[len(x)-j:]*=np.linspace(1,0,j)\n"
                              "    events.append({'audio':x*(level/max(1e-6,np.abs(x).max())),'frame':frame})\n"
                              f"c=sfx.load_mc_sfx({sfx._all_sounds()[0]!r})\nadd(3,c,1.2)\nevents.append({{'audio':c/abs(c).max(),'frame':9,'gain':1.4}})\n"
                              "sfx.mix_audio(None,events,'never.wav',duration_sec=2)\n")
    for name in ("load_mc_sfx", "elevenlabs_sfx", "mix_audio"):
        monkeypatch.setattr(sfx, name, getattr(sfx, name))
    t = importer.import_sound_py(web.p, web.p.clips)
    assert [round(c.level, 3) for c in t.cues] == [1.2, 1.4] and [c.source.kind for c in t.cues] == ["mc", "clip"]


def test_one_unreadable_video_does_not_hide_the_other_projects(web):
    bad = paths.Project("half-rendered")
    bad.dir.mkdir(parents=True); bad.video.parent.mkdir(parents=True)
    bad.video.write_bytes(b"\0" * 2000)
    got = {p["slug"]: p for p in web.get("/api/projects").json()}
    assert got[SLUG]["hasVideo"] and not got["half-rendered"]["hasVideo"]


def test_a_damaged_file_never_becomes_the_original(web):
    good = web.p.timeline.read_bytes()
    web.p.timeline.write_bytes(good[:40])
    assert web.post(f"/api/projects/{SLUG}/open").status_code == 422
    web.p.timeline.write_bytes(good)
    o = opened(web)
    assert web.get(f"/api/projects/{SLUG}/original").json() == o["timeline"]


def test_two_first_opens_import_once(web, monkeypatch):
    body, runs = web.p.timeline.read_bytes(), []
    web.p.timeline.unlink()
    assert web.put(f"/api/projects/{SLUG}/timeline", json=json.loads(body), headers={"If-Match": cues.etag(b"")}).status_code == 404

    def create(p, seconds):
        runs.append(1); time.sleep(0.3); cues.write_atomic(p.timeline, body)
    monkeypatch.setattr(importer, "create", create)
    codes = []
    ts = [threading.Thread(target=lambda: codes.append(web.post(f"/api/projects/{SLUG}/open").status_code)) for _ in range(2)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert codes == [200, 200] and len(runs) == 1


def test_other_websites_cannot_load_anything_either(web):
    for site in ("cross-site", "same-site"):
        assert web.get("/api/projects", headers={"Sec-Fetch-Site": site}).status_code == 403
    for site in ("same-origin", "none"):
        assert web.get("/api/projects", headers={"Sec-Fetch-Site": site}).status_code == 200


def test_ducking_ends_with_the_video(web):
    """The voice talks to its last sample. The curve has to come back down after it, as it does in the export."""
    env = web.get(f"/api/projects/{SLUG}/speech").json()
    assert len(env) == 200 and max(env) > 0.9 and env[-1] == 0


def test_a_missing_voice_is_no_speech(web):
    web.p.voice.unlink()
    assert web.get(f"/api/projects/{SLUG}/speech").json() == []


def test_a_blank_prompt_is_refused(web):
    assert web.post("/api/sounds/generate", json={"prompt": "     ", "seconds": 1, "confirmed": True}).status_code == 422


def test_a_bad_export_is_not_left_behind(web, monkeypatch):
    real = media.probe
    monkeypatch.setattr(media, "probe", lambda f: real(f) | ({"frames": 1} if f.parent == web.p.exports else {}))
    with pytest.raises(media.MediaError):
        media.export(web.p, cues.load(web.p))
    assert not list(web.p.exports.glob("*.mp4"))
