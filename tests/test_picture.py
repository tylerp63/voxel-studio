"""Shots, captions, line rewrites, zooms and cuts, checked on the frames and sound that come out."""
import base64, json, os, subprocess, time, types
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import pytest

from studio import captions, cues, jobs, media, picture, shots, voice
from studio.paths import DATA, sfx
from studio.track import Track
from tests.test_app import SLUG, opened, wait, web  # noqa: F401

W, H = 270, 480


def frames(f, w=W, h=H):
    r = subprocess.run(["ffmpeg", "-v", "error", "-i", str(f), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(r, np.uint8).reshape(-1, h, w, 3).astype(int)


def film(out, source, n=120):
    """One picture per frame, so every frame can be recognised by its brightness."""
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"{source}:s={W}x{H}:r=60:d={n / 60}", "-vf", "format=gray,geq=lum='40+N*1.5',format=yuvj420p", "-color_range", "pc", "-colorspace", "bt470bg", "-crf", "4", str(out)], check=True)


def solid(out, color, n):
    out.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={color}:s={W}x{H}:r=60", "-frames:v", str(n), "-vf", "format=yuvj420p", "-color_range", "pc", "-colorspace", "bt470bg", str(out)], check=True)


def silent(p):
    return cues.write_wav(p.dir / "silent.wav", np.zeros(cues.SR * 3))


def timeline(**k):
    return cues.Timeline(frames=60, voice={"kind": "voice"}, cues=[], **k)


def test_a_new_shot_replaces_exactly_its_own_frames(web):
    p = web.p
    film(p.video, "color=c=black")
    solid(DATA / "shots" / SLUG / "red.mp4", "red", 20)
    t = timeline(shots=[{"start": 30, "end": 50, "clean": False, "file": "red.mp4"}, {"start": 60, "end": 80, "clean": True, "file": "red.mp4"}])
    out = frames(picture.make(p, t, silent(p), p.dir / "o.mp4"))
    red = out[:, :, :, 0].mean((1, 2)) - out[:, :, :, 1].mean((1, 2)) > 150
    assert len(out) == 120 and list(np.flatnonzero(red)) == list(range(30, 50))
    assert np.abs(out[~red] - frames(p.video)[~red]).mean() < 2
    with pytest.raises(media.MediaError):
        picture.make(p, t.model_copy(update={"shots": [cues.Shot(start=30, end=51, clean=False, file="red.mp4")]}), silent(p), p.dir / "o2.mp4")


def test_cuts_and_speed_move_the_picture_and_the_sound_together(web):
    p = web.p
    film(p.video, "color=c=black")
    beep = np.zeros(cues.SR * 2)
    beep[int(1.5 * cues.SR):int(1.5 * cues.SR) + 480] = 0.8             # a click on video frame 90
    cues.write_wav(p.voice, beep)
    t = timeline(pace=[{"id": "a", "start": 10, "end": 20, "rate": 0}, {"id": "b", "start": 20, "end": 40, "rate": 2}])
    assert Track(t).frames == 20 + 20 + 40
    out = frames(picture.make(p, t, cues.render(p, t, p.dir / "m.wav"), p.dir / "o.mp4"))
    was = (out.mean((1, 2, 3)) - frames(p.video)[0].mean()) / 1.5
    assert len(out) == 80
    assert np.abs(was - np.r_[np.arange(20), 40 + np.arange(20) * 2, 80 + np.arange(40)]).max() < 0.9
    mix = sfx.decode(p.dir / "m.wav")
    assert len(mix) == 80 * 800 and abs(np.argmax(np.abs(mix) > 0.3) / cues.SR - 50 / 60) < 0.002


def test_a_sound_in_a_cut_is_dropped_and_one_after_it_moves(web):
    p = web.p
    src = {"kind": "mc", "path": sfx._all_sounds()[0]}
    t = cues.Timeline(frames=60, voice={"kind": "none"}, cues=[{"id": "in", "frame": 12, "dur": 0.1, "source": src}, {"id": "after", "frame": 40, "dur": 0.1, "source": src}], pace=[{"id": "a", "start": 10, "end": 20, "rate": 0}])
    e = cues.events(p, t, Track(t))
    assert [round(x["sec"], 3) for x in e] == [1.0]


def clip(id, start, end, **k):
    return {"id": id, "start": start, "end": end, **k}


def shown(p, t):
    """Which frame of the original each frame of the result is."""
    out = frames(picture.make(p, t, cues.render(p, t, p.dir / "m.wav"), p.dir / "o.mp4"))
    return (out.mean((1, 2, 3)) - frames(p.video)[0].mean()) / 1.5


def test_clips_play_in_their_new_order_with_copies_and_a_freeze_frame(web):
    p = web.p
    film(p.video, "color=c=black")
    beep = np.zeros(cues.SR * 2)
    beep[int(1.5 * cues.SR):int(1.5 * cues.SR) + 480] = 0.8             # a click on video frame 90
    cues.write_wav(p.voice, beep)
    t = timeline(clips=[clip("b", 40, 50), clip("a", 0, 10), clip("h", 10, 11, hold=8), clip("c", 10, 20, rate=0.5), clip("b2", 40, 50)])
    want = np.r_[80:100, 0:20, np.full(16, 20), 20 + np.arange(40) // 2, 80:100]
    got = shown(p, t)
    assert len(got) == len(want) and [x for x in zip(range(len(want)), want, got.round(1)) if abs(x[1] - x[2]) > 0.9] == []
    mix = np.abs(sfx.decode(p.dir / "m.wav"))
    starts = [i for i in np.flatnonzero(mix > 0.3) if not (mix[max(0, i - 2400):i] > 0.3).any()]
    assert len(mix) == len(want) * 800 and np.allclose(np.array(starts) / cues.SR, [10 / 60, 106 / 60], atol=0.002)


def test_fades_go_to_black_and_silence_and_leave_the_rest_alone(web):
    p = web.p
    solid(p.video, "white", 120)
    cues.write_wav(p.voice, np.sin(np.arange(cues.SR * 2) * 0.1) * 0.5)
    t = timeline(clips=[clip("a", 0, 30, fadeOut=0.2), clip("b", 30, 60, fadeIn=0.2)])
    light = frames(picture.make(p, t, cues.render(p, t, p.dir / "m.wav"), p.dir / "o.mp4")).mean((1, 2, 3))
    assert light[:48].min() > 250 and light[73:].min() > 250 and light[59:61].min() < 25 and light[60] < 5
    assert (np.diff(light[48:60]) < 0).all() and (np.diff(light[60:72]) > 0).all()
    mix = np.abs(sfx.decode(p.dir / "m.wav"))
    assert mix[cues.SR - 200:cues.SR + 200].max() < 0.02 and mix[:cues.SR // 2].max() > 0.2


def test_a_sound_comes_along_with_every_clip_that_shows_it_and_stops_with_it(web):
    src = {"kind": "mc", "path": sfx._all_sounds()[0]}
    t = cues.Timeline(frames=60, voice={"kind": "none"}, cues=[{"id": "x", "frame": 28, "dur": 1, "source": src}], clips=[clip("a", 20, 30), clip("b", 0, 30), clip("c", 30, 60)])
    e = cues.events(web.p, t, Track(t))
    assert [(round(x["sec"], 3), round(len(x["audio"]) / cues.SR, 3)) for x in e] == [(round(8 / 30, 3), round(2 / 30, 3)), (round(38 / 30, 3), 1)]


def test_a_sound_right_at_a_freeze_frame_starts_as_the_picture_stops(web):
    src = {"kind": "mc", "path": sfx._all_sounds()[0]}
    t = cues.Timeline(frames=60, voice={"kind": "none"}, cues=[{"id": "x", "frame": 20, "dur": 0.2, "source": src}, {"id": "y", "frame": 23, "dur": 0.2, "source": src}],
                      clips=[clip("a", 0, 20), clip("h", 20, 21, hold=30), clip("b", 20, 60)])
    assert [round(x["sec"], 3) for x in cues.events(web.p, t, Track(t))] == [round(20 / 30, 3), round(53 / 30, 3)]


def test_zooms_and_captions_follow_a_moved_clip(web):
    p = web.p
    solid(p.video, "red", 120)
    solid(p.clean, "blue", 120)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(p.clean), "-vf", "drawbox=85:40:100:100:white:fill,format=yuvj420p", "-color_range", "pc", "-colorspace", "bt470bg", str(p.dir / "box.mp4")], check=True)
    os.replace(p.dir / "box.mp4", p.clean)
    t = timeline(clips=[clip("b", 30, 60), clip("a", 0, 30)], effects=[{"id": "z", "kind": "zoom", "start": 40, "end": 50, "amount": 0.5}],
                 captions={"y": 1200, "size": 10, "items": [{"id": "a", "s": 0.5, "e": 1.0, "text": "HI YOU"}]})
    out = frames(picture.make(p, t, silent(p), p.dir / "o.mp4"))
    lit = [(f[290:330].min(-1) > 200).any() for f in out]
    box = (out[:, :200].min(-1) > 128).mean((1, 2))
    assert list(np.flatnonzero(lit)) == list(range(90, 120))
    assert list(np.flatnonzero(np.abs(box - box[0]) > box[0] * 0.02))[0] in range(20, 24) and np.abs(box[41:] - box[0]).max() < box[0] * 0.02


def test_an_older_file_opens_with_its_cuts_as_clips_and_a_split_alone_changes_nothing(web):
    t = timeline(pace=[{"id": "a", "start": 0, "end": 10, "rate": 0}, {"id": "b", "start": 20, "end": 40, "rate": 2}])
    assert [(c.start, c.end, c.rate) for c in t.clips] == [(10, 20, 1), (20, 40, 2), (40, 60, 1)] and "pace" not in t.model_dump()
    assert timeline().plain and timeline(clips=[clip("a", 0, 7), clip("b", 7, 60)]).plain
    assert not timeline(clips=[clip("b", 7, 60), clip("a", 0, 7)]).plain
    o = opened(web)
    assert [(c["start"], c["end"]) for c in o["timeline"]["clips"]] == [(0, o["timeline"]["frames"])]


@pytest.mark.parametrize("bad", [[], [clip("a", 0, 61)], [clip("a", 5, 5)], [clip("a", 0, 60), clip("a", 0, 60)], [clip("a", 0, 10)], [clip("a", 0, 60, rate=4)], [clip("a", 0, 60, hold=5)]])
def test_impossible_clips_are_refused(bad):
    with pytest.raises(ValueError):
        timeline(clips=bad)


def test_a_zoom_is_closest_in_the_middle_and_leaves_other_frames_alone(web):
    p = web.p
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=black:s={W}x{H}:r=60:d=2", "-vf", "drawbox=85:190:100:100:white:fill,format=yuvj420p", "-color_range", "pc", "-colorspace", "bt470bg", "-crf", "4", str(p.video)], check=True)
    t = timeline(effects=[{"id": "z", "kind": "zoom", "start": 10, "end": 50, "amount": 0.5}])
    area = (frames(picture.make(p, t, silent(p), p.dir / "o.mp4")) > 128).mean((1, 2, 3))
    assert area[0] == area[19] == area[100] and abs(area[60] / area[0] - 2.25) < 0.05 and area[0] < area[26] < area[60]
    shaken = frames(picture.make(p, timeline(effects=[{"id": "s", "kind": "shake", "start": 10, "end": 50, "amount": 0.03}]), silent(p), p.dir / "s.mp4"))
    assert np.ptp([np.flatnonzero(f[240, :, 0] > 128)[0] for f in shaken[20:40]]) >= 3


def test_captions_are_drawn_on_the_clean_picture_in_their_own_time(web):
    p = web.p
    solid(p.video, "red", 120)
    t = timeline(captions={"y": 1200, "size": 10, "items": [{"id": "a", "s": 0.5, "e": 1.0, "text": "HI YOU", "hot": [1], "hotColor": "#00ff00"}]})
    assert not opened(web)["hasClean"]
    with pytest.raises(Exception, match="caption-free"):
        picture.make(p, t, silent(p), p.dir / "o.mp4")
    solid(p.clean, "blue", 120)
    assert opened(web)["hasClean"]
    out = frames(picture.make(p, t, silent(p), p.dir / "o.mp4"))
    lit = [(f[290:330].min(-1) > 200).any() for f in out]
    assert list(np.flatnonzero(lit)) == list(range(30, 60))
    assert ((out[50, ..., 1] > 180) & (out[50, ..., 0] < 100)).any() and out[10, 10, 10, 2] > 240
    png = web.get("/api/caption.png", params={"caption": t.captions.items[0].model_dump_json(), "size": 10})
    assert png.status_code == 200 and png.content.startswith(b"\x89PNG")


def test_phrases_end_with_sentences_and_lines():
    w = [{"w": x, "s": i, "e": i + 0.5, "line": n} for i, (x, n) in enumerate([("Pick", 1), ("number", 1), ("one.", 1), ("Not", 1), ("me", 2)])]
    c = captions.build(w, captions.look("which-one-saves-you"))
    assert [x.text for x in c] == ["PICK NUMBER ONE.", "NOT", "ME"] and c[0].hot == [1, 2] and c[0].e == 3 and c[1].e == 4


# ---- rewriting a line
TTS = '''
import json, os, pathlib, urllib.request
here = pathlib.Path(__file__).parent
for i, text in enumerate(["One two.", "Three four."]):
    req = urllib.request.Request("https://api.elevenlabs.io/v1/text-to-speech/VoiceA?output_format=x", data=json.dumps({"text": text, "model_id": "m1", "voice_settings": {"speed": 1 + i / 10}}).encode(), headers={"xi-api-key": os.environ["ELEVENLABS_API_KEY"]})
    (here / f"line{i}.mp3").write_bytes(urllib.request.urlopen(req).read())
'''


@pytest.fixture
def spoken(web, monkeypatch, tmp_path):
    p = web.p
    p.script.write_text("# t\nB01 | One two.\nB02 | Three four.\n")
    p.tts_py.write_text(TTS)
    p.words.write_text(json.dumps([{"w": w, "s": s, "e": s + 0.3} for w, s in (("One", 0.1), ("two.", 0.5), ("Three", 1.0), ("four.", 1.4))]))
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key")
    mp3 = tmp_path / "say.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=900:d=0.6", "-af", "volume=0.9", str(mp3)], check=True)
    sent = []

    def post(url, **k):
        sent.append((url, k["json"]))
        text = k["json"]["text"]
        a = {"characters": list(text), "character_start_times_seconds": [i * 0.6 / len(text) for i in range(len(text))], "character_end_times_seconds": [(i + 1) * 0.6 / len(text) for i in range(len(text))]}
        return types.SimpleNamespace(status_code=200, json=lambda: {"audio_base64": base64.b64encode(mp3.read_bytes()).decode(), "alignment": a})
    monkeypatch.setattr(voice.requests, "post", post)
    web.sent = sent
    return web


def test_a_line_is_said_again_in_the_same_voice_and_only_that_line_changes(spoken):
    web, p = spoken, spoken.p
    url = f"/api/projects/{SLUG}/lines/2/speak"
    assert web.post(url, json={"text": "Five six."}).status_code == 400 and not web.sent          # never without a yes
    assert web.post(url, json={"text": "far too many words " * 10, "confirmed": True}).status_code == 422 and not web.sent
    got = wait(web, web.post(url, json={"text": "Five six.", "confirmed": True}))["result"]
    where, body = web.sent[0]
    assert "/VoiceA/with-timestamps" in where and body["voice_settings"] == {"speed": 1.1} and body["previous_text"] == "One two." and body["next_text"] == ""
    assert [w["w"] for w in got["take"]["words"]] == ["Five", "six."] and got["over"] == 0
    assert not (p.dir / "audio/line0.mp3").exists()
    o = opened(web)
    r = web.put(f"/api/projects/{SLUG}/timeline", json=o["timeline"] | {"takes": [got["take"]]}, headers={"If-Match": o["etag"]})
    assert r.status_code == 200, r.text
    was, now = sfx.decode(p.voice), sfx.decode(cues.voice_file(p, cues.load(p)))
    cut = int(0.85 * cues.SR)
    assert np.abs(now[:cut] - was[:cut]).max() < 1e-3
    mid = now[int(1.1 * cues.SR):int(1.3 * cues.SR)]
    assert abs(np.argmax(np.abs(np.fft.rfft(mid))) * cues.SR / len(mid) - 900) < 20                # the new voice, and nothing of the old one
    assert abs(np.abs(mid).max() / np.abs(was[:cut]).max() - 1) < 0.15
    assert web.get(f"/api/projects/{SLUG}/lines").json()["lines"][1]["takes"][0]["take"] == got["take"]
    assert len(web.sent) == 1


def test_the_joined_voice_is_built_once_when_asked_for_at_the_same_moment(spoken, monkeypatch):
    web = spoken
    o = opened(web)
    got = wait(web, web.post(f"/api/projects/{SLUG}/lines/2/speak", json={"text": "Five six.", "confirmed": True}))["result"]
    t = cues.Timeline(**(o["timeline"] | {"takes": [got["take"]]}))
    built, write = [], cues.write_wav
    monkeypatch.setattr(cues, "write_wav", lambda out, x: (built.append(out), time.sleep(0.2), write(out, x))[2])
    with ThreadPoolExecutor(4) as pool:
        files = list(pool.map(lambda _: cues.voice_file(web.p, t), range(4)))
    assert len(built) == 1 and set(files) == {built[0]}


def test_a_take_or_shot_that_is_not_there_is_refused(web):
    o = opened(web)
    for bad in ({"shots": [{"start": 0, "end": 5, "clean": False, "file": "../x.mp4"}]}, {"takes": [{"line": 1, "text": "a", "file": "no.mp3", "start": 0, "end": 1, "at": 0, "clipStart": 0, "clipEnd": 1, "words": []}]}):
        assert web.put(f"/api/projects/{SLUG}/timeline", json=o["timeline"] | bad, headers={"If-Match": o["etag"]}).status_code == 404


def test_a_shot_is_not_rendered_while_the_card_is_busy_or_when_the_scene_changed(web, monkeypatch):
    p = web.p
    p.plan.parent.mkdir(parents=True)
    plan = {"fps": 30, "shots": [{"startFrame": 0, "endFrame": 20, "narrationText": "a"}, {"startFrame": 20, "endFrame": 60}]}
    p.plan.write_text(json.dumps(plan))
    assert [(s["start"], s["end"]) for s in opened(web)["shots"]] == [(0, 40), (40, 120)] and opened(web)["cuts"] == [0, 20]
    monkeypatch.setattr(shots, "_node", lambda *a: pytest.fail("rendered"))
    monkeypatch.setattr(shots, "busy", lambda: "busy with a game")
    r = wait(web, web.post(f"/api/projects/{SLUG}/shots/render", json={"start": 0, "end": 40, "clean": False}))
    assert r["state"] == "failed" and "busy with a game" in r["error"]
    plan["shots"][1]["endFrame"] = 90
    p.plan.write_text(json.dumps(plan))
    assert opened(web)["shots"] == []


def test_a_check_copy_is_small_and_has_the_edits(web):
    o = opened(web)
    tag = web.put(f"/api/projects/{SLUG}/timeline", json=o["timeline"] | {"clips": [{"id": "a", "start": 30, "end": 60}]}, headers={"If-Match": o["etag"]}).json()["etag"]
    j = wait(web, web.post(f"/api/projects/{SLUG}/check", headers={"If-Match": tag}))
    assert j["state"] == "done", j
    assert web.get(j["result"]).status_code == 200
    info = media.probe(DATA / "checks" / f"{SLUG}.mp4")
    assert info["width"] == 540 and info["frames"] == 60


@pytest.mark.parametrize("bad", [{"pace": [{"id": "a", "start": 0, "end": 55, "rate": 0}]}, {"pace": [{"id": "a", "start": 0, "end": 20, "rate": 0}, {"id": "b", "start": 10, "end": 30, "rate": 2}]}, {"pace": [{"id": "a", "start": 0, "end": 9, "rate": 0.1}]}])
def test_impossible_edits_of_an_older_file_are_refused(bad):
    with pytest.raises(ValueError):
        timeline(**bad)


def test_an_old_caption_free_copy_is_made_again_and_not_used(web, monkeypatch):
    p = web.p
    solid(p.clean, "blue", 120)
    new, old = p.video.parent / "00000-00119.mp4", p.clean.parent / "00000-00119.mp4"
    new.write_bytes(b"new"); old.write_bytes(b"old")
    os.utime(old, (1000, 1000))                              # the video was rendered again later
    assert not web.post(f"/api/projects/{SLUG}/open").json()["hasClean"]
    monkeypatch.setattr(shots, "busy", lambda: None)

    def render(args, line):
        assert "--no-captions" in args and not old.exists()  # the engine would keep a part that is still there
        old.write_bytes(b"made again")
    monkeypatch.setattr(shots, "_node", render)
    wait(web, web.post(f"/api/projects/{SLUG}/clean"))
    assert old.read_bytes() == b"made again" and web.post(f"/api/projects/{SLUG}/open").json()["hasClean"]


def test_captions_that_cannot_be_drawn_stop_the_export_with_a_reason(web, monkeypatch):
    film(web.p.video, "color=c=black")
    film(web.p.clean, "color=c=black")
    monkeypatch.setattr(captions, "_font", lambda: (_ for _ in ()).throw(FileNotFoundError("no font")))
    t = timeline(captions={"y": 1200, "size": 10, "items": [{"id": "a", "s": 0.5, "e": 1.0, "text": "NOT DRAWN YET"}]})
    out = web.p.dir / "broken.mp4"
    with pytest.raises(media.MediaError, match="no font"):
        picture.make(web.p, t, silent(web.p), out)
    assert not out.exists()


def test_two_new_lines_next_to_each_other_do_not_silence_each_other(spoken):
    p = spoken.p
    take = {"text": "a", "file": "a.mp3", "clipStart": 0, "clipEnd": 0.6, "words": []}
    tone = cues.write_wav(DATA / "takes" / p.slug / "a.wav", np.sin(np.arange(cues.SR) * 2 * np.pi * 900 / cues.SR) * 0.5)
    take["file"] = tone.name
    t = timeline(takes=[take | {"line": 1, "start": 0.1, "end": 0.6, "at": 0.1}, take | {"line": 2, "start": 0.65, "end": 1.4, "at": 1.0}])
    now = sfx.decode(cues.voice_file(p, t))
    assert np.abs(now[int(0.66 * cues.SR):int(0.69 * cues.SR)]).max() > 0.3          # the end of the first one is still there


def test_looking_at_the_voice_script_never_writes_a_file(spoken):
    p = spoken.p
    keep = p.dir / "audio/keep.txt"
    keep.write_text("mine")
    p.tts_py.write_text(TTS + "import os, subprocess\ntry: open(here / 'keep.txt', 'w')\nexcept OSError: pass\nos.replace(here / 'keep.txt', here / 'gone.txt')\n")
    assert voice.settings(p, 1)["voice"] == "VoiceA" and keep.read_text() == "mine"


def test_a_30_fps_video_keeps_its_length_and_its_own_frames_around_a_new_shot(web):
    p = web.p
    (DATA / "shots" / SLUG).mkdir(parents=True, exist_ok=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=black:s={W}x{H}:r=30", "-frames:v", "60", "-vf", "format=yuvj420p", "-color_range", "pc", "-colorspace", "bt470bg", str(p.video)], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=red:s={W}x{H}:r=30", "-frames:v", "10", "-vf", "format=yuvj420p", "-color_range", "pc", "-colorspace", "bt470bg", str(DATA / "shots" / SLUG / "red30.mp4")], check=True)
    t = timeline(shots=[{"start": 40, "end": 50, "clean": False, "file": "red30.mp4"}], pace=[{"id": "a", "start": 0, "end": 10, "rate": 0}], effects=[])
    out = p.dir / "o.mp4"
    picture.make(p, t, cues.render(p, t, p.dir / "m.wav"), out)
    assert list(np.flatnonzero(frames(out)[:, :, :, 0].mean((1, 2)) > 150)) == list(range(30, 40))
    assert media.probe(out)["frames"] == 50 and abs(len(sfx.decode(p.dir / "m.wav")) / cues.SR - 50 / 30) < 0.002


def test_a_line_with_too_many_words_is_refused_before_it_costs_anything(spoken, monkeypatch):
    monkeypatch.setattr(voice, "estimate", lambda *_: 0)
    r = spoken.post(f"/api/projects/{SLUG}/lines/2/speak", json={"text": "a " * 201, "confirmed": True})
    assert r.status_code == 422 and "200 words" in r.json()["error"] and not spoken.sent


def test_a_damaged_recording_does_not_hide_the_lines(spoken):
    f = DATA / "takes" / SLUG / "002-1.mp3"
    cues.write_atomic(f, b"not a sound")
    cues.write_atomic(f.with_suffix(".json"), b"{}")
    try:
        assert len(spoken.get(f"/api/projects/{SLUG}/lines").json()["lines"]) == 2
    finally:
        f.unlink(), f.with_suffix(".json").unlink()


def test_the_scene_folder_is_found_with_or_without_public_and_never_outside(web):
    p = web.p
    (p.dir / "anim").mkdir()
    for stage, want in (("public/a/b", "public/a/b"), ("a/b", "public/a/b"), ("../../x", f"public/mc-preview/{SLUG}")):
        (p.dir / "anim/project.json").write_text(json.dumps({"stage": stage}))
        assert p.plan.as_posix().endswith(f"/{want}/short/plan.json")


def test_a_video_shorter_than_a_second_is_allowed_without_cuts():
    cues.Timeline(frames=20, voice={"kind": "none"}, cues=[])
    with pytest.raises(ValueError):
        cues.Timeline(frames=20, voice={"kind": "none"}, cues=[], pace=[{"id": "a", "start": 0, "end": 5, "rate": 0}])


def test_a_preview_that_exists_does_not_wait_for_a_long_render(web):
    wait(web, web.post(f"/api/projects/{SLUG}/preview"))
    jobs.start("slow", lambda: time.sleep(1.5))
    r = web.post(f"/api/projects/{SLUG}/preview").json()
    assert r["state"] == "done" and web.get(r["result"]).status_code == 200


def test_a_project_without_a_timeline_gets_an_answer(web):
    web.p.timeline.unlink()
    assert web.get(f"/api/projects/{SLUG}/lines").status_code == 404
    web.p.timeline.write_text("{}")
    assert web.get(f"/api/projects/{SLUG}/lines").status_code == 422
