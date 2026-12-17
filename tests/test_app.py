"""The server as the browser uses it, on the smallest copy of a project that still works."""
import json, os, shutil, subprocess, threading, time
from datetime import date

import numpy as np
import pytest
from fastapi.testclient import TestClient

from studio import channels, cues, ideas, importer, jobs, media, paths, store, tiktok, uploads
from studio.app import app
from studio.paths import Project, sfx

SLUG = "tiny-test"


@pytest.fixture
def web(monkeypatch, tmp_path):
    """A two second project with one Minecraft sound, in a throwaway engine folder."""
    monkeypatch.setattr(paths, "ENGINE", tmp_path)
    data = tmp_path / "data"
    monkeypatch.setattr(paths, "DATA", data)
    monkeypatch.setattr(store, "DATA", data)
    monkeypatch.setattr(channels, "DATA", data)
    monkeypatch.setenv("VOXEL_TIKTOK_DIR", str(tmp_path / "tiktok"))
    monkeypatch.delenv("TIKTOK_CLIENT_KEY", raising=False)
    monkeypatch.delenv("TIKTOK_CLIENT_SECRET", raising=False)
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
    t = cues.load(web.p)
    f = media.preview(web.p, t)
    stamp = f.stat().st_mtime_ns
    assert media.preview(web.p, t).stat().st_mtime_ns == stamp and media.probe(f)["width"] == 540


def test_an_uploaded_wav_is_kept_once_and_can_be_placed(web, monkeypatch):
    monkeypatch.setattr(sfx, "decode", lambda path, sr=48000: np.zeros(int(sr * 0.4)))
    body = b"RIFFnot-really-but-the-decoder-is-stubbed-here!!"
    first = web.post("/api/sounds/upload", params={"name": "Door Creak.wav"}, content=body, headers={"Content-Type": "application/octet-stream"})
    assert first.status_code == 200, first.text
    source = first.json()
    assert source["kind"] == "upload" and source["label"] == "Door Creak.wav"
    again = web.post("/api/sounds/upload", params={"name": "better-name.wav"}, content=body).json()
    assert again["file"] == source["file"] and again["label"] == "better-name.wav"
    listed = web.get("/api/sounds").json()["uploads"]
    assert listed == [again]
    assert web.get("/api/sounds/file", params={"kind": "upload", "path": source["file"]}).content == body
    o = opened(web)
    o["timeline"]["cues"][0]["source"] = source
    saved = web.put(f"/api/projects/{SLUG}/timeline", json=o["timeline"], headers={"If-Match": o["etag"]})
    assert saved.status_code == 200, saved.text
    assert opened(web)["timeline"]["cues"][0]["source"]["kind"] == "upload"


def test_a_bad_upload_is_refused(web, monkeypatch):
    before = sorted(p.name for p in (paths.DATA / "uploads").glob("*")) if (paths.DATA / "uploads").is_dir() else []
    monkeypatch.setattr(uploads, "MAX_BYTES", 40)
    assert web.post("/api/sounds/upload", params={"name": "notes.txt"}, content=b"not-a-wav-file-name-is-what-matters").status_code == 400
    assert web.post("/api/sounds/upload", params={"name": "big.wav"}, content=b"x" * 41).status_code == 400
    monkeypatch.setattr(sfx, "decode", lambda path, sr=48000: (_ for _ in ()).throw(RuntimeError("no")))
    assert web.post("/api/sounds/upload", params={"name": "bad.mp3"}, content=b"not-audio-bytes-that-are-long-enough!!").status_code == 400
    monkeypatch.setattr(sfx, "decode", lambda path, sr=48000: np.zeros(sr * 61))
    assert web.post("/api/sounds/upload", params={"name": "long.wav"}, content=b"not-audio-bytes-that-are-long-enough!!").status_code == 400
    after = sorted(p.name for p in (paths.DATA / "uploads").glob("*")) if (paths.DATA / "uploads").is_dir() else []
    assert after == before
    assert web.get("/api/sounds/file", params={"kind": "upload", "path": "../names.json"}).status_code == 404


def test_a_saved_key_is_used_and_not_printed(monkeypatch, tmp_path, capsys):
    vault = tmp_path / "OpenBot" / "agent-api-keys" / ".vault" / "agent"
    vault.mkdir(parents=True)
    (vault / "ELEVENLABS_API_KEY").write_text("test-key-value\n", encoding="utf-8")
    monkeypatch.setenv("APPDATA", str(tmp_path))
    monkeypatch.delenv("ELEVENLABS_API_KEY", raising=False)
    from studio.keyfile import load_elevenlabs_key
    assert load_elevenlabs_key() and os.environ["ELEVENLABS_API_KEY"] == "test-key-value"
    monkeypatch.setenv("ELEVENLABS_API_KEY", "already-set")
    assert load_elevenlabs_key() and os.environ["ELEVENLABS_API_KEY"] == "already-set"
    captured = capsys.readouterr()
    assert "test-key-value" not in captured.out + captured.err


def test_hours_of_sound_are_refused_without_decoding_them(web, monkeypatch, tmp_path):
    f = tmp_path / "long.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-t", "600", "-b:a", "8k", str(f)], check=True)
    monkeypatch.setattr(sfx, "decode", lambda *a: pytest.fail("decoded"))
    r = web.post("/api/sounds/upload", params={"name": "long.mp3"}, content=f.read_bytes())
    assert r.status_code == 400 and "60 seconds" in r.json()["error"]


@pytest.mark.parametrize("saved", [b"\xef\xbb\xbfkey-1\r\n", b"key-1"])
def test_a_key_file_saved_by_notepad_works_and_an_unreadable_one_is_skipped(monkeypatch, tmp_path, saved):
    from studio.keyfile import load_elevenlabs_key
    for name, data in (("a", b"\xff\xfek\x00"), ("b", saved)):
        f = tmp_path / "OpenBot/agent-api-keys/.vault" / name / "ELEVENLABS_API_KEY"
        f.parent.mkdir(parents=True)
        f.write_bytes(data)
    monkeypatch.setenv("APPDATA", str(tmp_path))
    monkeypatch.setenv("ELEVENLABS_API_KEY", "")
    assert load_elevenlabs_key() and os.environ["ELEVENLABS_API_KEY"] == "key-1"


def test_two_placeholders_can_be_renamed_and_remember_a_line(web):
    rows = web.get("/api/channels").json()
    assert [r["id"] for r in rows] == ["channel-1", "channel-2"]
    assert rows[0]["signedIn"] is False
    saved = web.put("/api/channels/channel-1", json={"name": "Night Tales", "topic": "Stories after dark", "voice": "Quiet", "look": "Night", "hooks": ["The well was empty."]}).json()
    assert saved["name"] == "Night Tales" and saved["hooks"] == ["The well was empty."]
    assert "token" not in json.dumps(saved).lower()


def test_an_upload_does_nothing_until_it_is_confirmed(web, monkeypatch):
    monkeypatch.setattr(channels, "_run", lambda args: pytest.fail(str(args)))
    refused = web.post("/api/projects/tiny-test/youtube", json={"account": "channel-1", "title": "Hello", "confirmed": False})
    assert refused.status_code == 400 and "not confirmed" in refused.json()["error"]


def test_a_private_draft_uses_the_export_and_records_the_title(web, monkeypatch, tmp_path):
    monkeypatch.setenv("SHORTS_UPLOADER_DIR", str(tmp_path))
    (tmp_path / "token-channel-1.json").write_text("not-a-real-token", encoding="utf-8")
    web.p.exports.mkdir(parents=True)
    (web.p.exports / "cut.mp4").write_bytes(b"mp4")
    seen = {}

    def fake(args):
        seen["args"] = args
        return type("Result", (), {"returncode": 0, "stdout": "Uploaded as private: https://studio.youtube.com/video/abc/edit\n", "stderr": ""})()

    monkeypatch.setattr(channels, "_run", fake)
    job = wait(web, web.post("/api/projects/tiny-test/youtube", json={"account": "channel-1", "title": "Hello there", "confirmed": True}))
    assert job["state"] == "done", job
    assert job["result"]["link"].endswith("/abc/edit")
    assert seen["args"][seen["args"].index("--privacy") + 1] == "private"
    assert "--confirm-public" not in seen["args"]
    assert channels.warning("channel-1", "Hello there")


def test_an_idea_can_be_saved_on_a_day_and_does_not_start_work(web, monkeypatch):
    monkeypatch.setattr(jobs, "start", lambda *a, **k: pytest.fail("an idea must not start a job"))
    made = web.post("/api/ideas", json={"line": "The well was empty.", "channel": "channel-1"}).json()
    assert made["id"] == "idea-1" and made["day"] is None and made["warning"] is None
    day = date.today().isoformat()
    saved = web.put(f"/api/ideas/{made['id']}", json={"line": "The well was empty.", "channel": "channel-1", "day": day, "note": "Open on the well."}).json()
    assert saved["day"] == day and saved["note"] == "Open on the well."
    assert web.get("/api/ideas").json()[0]["day"] == day
    assert web.delete(f"/api/ideas/{made['id']}").status_code == 200
    assert web.get("/api/ideas").json() == []


def test_a_repeated_idea_is_warned_and_a_bad_day_is_refused(web):
    web.put("/api/channels/channel-1", json={"name": "Night Tales", "topic": "Stories", "voice": "Quiet", "look": "Night", "hooks": ["The well was empty."]})
    first = web.post("/api/ideas", json={"line": "The well was empty.", "channel": "channel-1"}).json()
    assert "opening line" in first["warning"]
    second = web.post("/api/ideas", json={"line": "The well was empty.", "channel": "channel-2"}).json()
    twin = web.put(f"/api/ideas/{second['id']}", json={"line": "The well was empty.", "channel": "channel-1", "day": None, "note": ""}).json()
    assert "already has this idea" in twin["warning"]
    refused = web.put(f"/api/ideas/{first['id']}", json={"line": "The well was empty.", "channel": "channel-1", "day": "tomorrow", "note": ""})
    assert refused.status_code == 422
    monkeypatch_max = ideas.MAX
    ideas.MAX = 1
    try:
        full = web.post("/api/ideas", json={"line": "One more.", "channel": "channel-2"})
        assert full.status_code == 422 and "holds" in full.json()["error"]
    finally:
        ideas.MAX = monkeypatch_max


def test_the_queue_names_the_job_and_keeps_the_next_one_waiting(web):
    gate = threading.Event()
    first = jobs.start("export held", lambda: gate.wait(5) or "done")
    second = jobs.start("shot other 0 False", lambda: "later")
    try:
        rows = {row["id"]: row for row in web.get("/api/jobs").json()}
        assert rows[first["id"]]["state"] in ("waiting", "running")
        assert rows[second["id"]]["state"] == "waiting"
        assert rows[first["id"]]["name"] == "Export: held"
        assert rows[second["id"]]["name"] == "Shot render: other"
        assert "result" not in rows[first["id"]] and "key" not in rows[first["id"]]
    finally:
        gate.set()
        for _ in range(100):
            if jobs.get(second["id"])["state"] in ("done", "failed"):
                return
            time.sleep(0.05)
        raise AssertionError("the waiting job never ran")


def test_a_result_that_was_already_ready_is_not_shown_on_the_queue():
    made = jobs.done("already there")
    assert all(row["id"] != made["id"] for row in jobs.board())


def test_tiktok_chunk_sizes_follow_the_published_limits():
    assert tiktok.plan(4_194_304) == (4_194_304, 1)
    assert tiktok.plan(50_000_123) == (50_000_123, 1)
    assert tiktok.plan(64 * 1024 * 1024) == (64 * 1024 * 1024, 1)
    assert tiktok.plan(65 * 1024 * 1024) == (10 * 1024 * 1024, 6)


def test_a_tiktok_draft_does_nothing_until_it_is_confirmed(web, monkeypatch):
    monkeypatch.setattr(tiktok, "_request", lambda *a, **k: pytest.fail("tiktok was called"))
    refused = web.post("/api/projects/tiny-test/tiktok", json={"account": "channel-1", "title": "Hello", "confirmed": False})
    assert refused.status_code == 400 and "not confirmed" in refused.json()["error"]


def test_a_tiktok_inbox_draft_never_uses_the_public_post(web, monkeypatch, tmp_path):
    folder = tmp_path / "tiktok"
    folder.mkdir()
    (folder / "token-channel-1.json").write_text(json.dumps({"access_token": "act.not-real", "expires_at": 9e12}), encoding="utf-8")
    web.p.exports.mkdir(parents=True)
    (web.p.exports / "cut.mp4").write_bytes(b"12345678")
    seen = []

    def fake(method, url, headers, body=None, timeout=120):
        seen.append((method, url, body))
        assert "act.not-real" not in url
        if url == tiktok.INBOX:
            assert b"post_info" not in body and b"privacy" not in body
            return 200, {}, json.dumps({"data": {"publish_id": "p1", "upload_url": "https://upload.us.tiktokapis.com/video/?upload_id=1"}, "error": {"code": "ok"}}).encode()
        if url.startswith("https://upload.us.tiktokapis.com/"):
            assert headers["Content-Range"] == "bytes 0-7/8"
            return 201, {}, b""
        if url == tiktok.STATUS:
            return 200, {}, json.dumps({"data": {"status": "SEND_TO_USER_INBOX"}, "error": {"code": "ok"}}).encode()
        raise AssertionError(url)

    monkeypatch.setattr(tiktok, "_request", fake)
    job = wait(web, web.post("/api/projects/tiny-test/tiktok", json={"account": "channel-1", "title": "Hello there", "confirmed": True}))
    assert job["state"] == "done", job
    text = json.dumps(job)
    assert "act.not-real" not in text and "publish/video/init" not in text
    assert job["result"]["note"].startswith("It is in your TikTok inbox")
    assert seen[0][1] == tiktok.INBOX
    assert channels.warning("channel-1", "Hello there")
