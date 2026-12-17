"""Batch: stories, styles, characters, script handover and downloads, through the real server."""
import pytest
from fastapi.testclient import TestClient

from studio import batch, paths
from studio.app import app

SCRIPT = "\n".join(f"B{n:02d} | Line number {n} of the story." for n in range(1, 11))


@pytest.fixture
def web(monkeypatch, tmp_path):
    monkeypatch.setattr(paths, "DATA", tmp_path / "data")
    monkeypatch.setattr(paths, "ENGINE", tmp_path / "engine")
    monkeypatch.setenv("VOXEL_DOWNLOADS", str(tmp_path / "dl"))
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.setenv("APPDATA", str(tmp_path / "nowhere"))
    return TestClient(app, base_url="http://127.0.0.1:4310")


def style(web, name="Minecraft calm", world="minecraft", characters=()):
    return web.put("/api/batch/styles", json={"name": name, "world": world, "characters": list(characters)})


def test_library_starts_with_three_ready_styles_and_says_gemini_is_missing(web):
    lib = web.get("/api/batch/library").json()
    assert [s["name"] for s in lib["styles"]] == ["Calm storyteller", "Fast hype", "Spooky night"]
    assert all(s["ready"] and s["characters"] == [] and s["world"] == "minecraft" for s in lib["styles"])
    assert lib["writerReady"] is False and lib["maxVideos"] == 12


def test_reference_rules(web):
    assert web.post("/api/batch/references", json={"kind": "link", "label": "", "value": "javascript:alert(1)"}).status_code == 422
    assert web.post("/api/batch/references", json={"kind": "file", "label": "", "value": "C:/nope/x.mp4"}).status_code == 422
    ok = web.post("/api/batch/references", json={"kind": "link", "label": "Idea", "value": "https://youtu.be/abc"})
    assert ok.status_code == 200 and web.get("/api/batch/library").json()["references"][0]["label"] == "Idea"


def test_characters_stay_in_their_world(web):
    up = web.post("/api/batch/characters?world=minecraft&name=Bee&filename=bee.glb", content=b"glTF")
    assert up.status_code == 200
    cid = up.json()["id"]
    assert web.post("/api/batch/characters?world=minecraft&name=X&filename=x.exe", content=b"MZ").status_code == 422
    assert style(web, "Roblox bee", "roblox", [cid]).status_code == 422
    assert style(web, "Bee world", "minecraft", [cid]).status_code == 200
    assert web.delete(f"/api/batch/characters/{cid}").status_code == 422   # a style still uses it


def test_same_story_and_same_style_grids(web):
    a = style(web, "A").json()["id"]
    b = style(web, "B").json()["id"]
    g = web.post("/api/batch", json={"mode": "same-story", "stories": ["A bee saves the hive"], "styles": [a, b]}).json()
    assert [r["style"] for r in g["runs"]] == [a, b] and {r["story"] for r in g["runs"]} == {"A bee saves the hive"}
    h = web.post("/api/batch", json={"mode": "same-style", "stories": ["one", "two", "three"], "styles": [a]}).json()
    assert [r["story"] for r in h["runs"]] == ["one", "two", "three"]
    assert h["estimate"]["videos"] == 3 and h["estimate"]["credits"] == 1800
    assert web.post("/api/batch", json={"mode": "same-story", "stories": ["x", "y"], "styles": [a]}).status_code == 422


def test_batch_is_capped_at_twelve_and_roblox_is_refused(web):
    a = style(web, "A").json()["id"]
    over = web.post("/api/batch", json={"mode": "same-style", "stories": [f"s{i}" for i in range(13)], "styles": [a]})
    assert over.status_code == 422 and "12" in over.json()["error"]
    r = style(web, "Blocks", "roblox").json()["id"]
    refused = web.post("/api/batch", json={"mode": "same-story", "stories": ["s"], "styles": [r]})
    assert refused.status_code == 422 and "Roblox" in refused.json()["error"]


def test_a_good_script_is_handed_over_without_approval(web):
    a = style(web, "A").json()["id"]
    bid = web.post("/api/batch", json={"mode": "same-style", "stories": ["one", "two"], "styles": [a]}).json()["id"]
    # no Gemini key: nothing is written, the reason is kept, and nothing is handed over
    got = batch.write_scripts(bid)
    assert all(r["status"] == "empty" and "Gemini" in r["error"] for r in got["runs"])
    assert web.post(f"/api/batch/{bid}/runs/run-1/approve").status_code == 422
    # a writer that answers: one good script goes straight to the build folder, one stays empty
    got = batch.write_scripts(bid, writer=lambda story, st, refs: SCRIPT if story == "one" else "just prose")
    assert [r["status"] for r in got["runs"]] == ["handed-off", "empty"]
    assert web.put(f"/api/batch/{bid}/runs/run-1/script", json={"script": "not a script"}).status_code == 422
    done = web.post(f"/api/batch/{bid}/runs/run-1/approve").json()
    assert done["runs"][0]["status"] == "handed-off"
    folder = paths.DATA / "handoff" / f"{bid}-run-1"
    assert (folder / "SCRIPT.md").read_text().startswith("B01 | Line number 1")
    assert '"story": "one"' in (folder / "STYLE.json").read_text()
    assert web.put(f"/api/batch/{bid}/runs/run-1/script", json={"script": SCRIPT}).status_code == 422   # already handed over


def test_starter_styles_survive_a_restart_without_duplicating(web):
    first = [s["id"] for s in web.get("/api/batch/library").json()["styles"]]
    restarted = TestClient(app, base_url="http://127.0.0.1:4310")   # a fresh client on the same data folder
    again = restarted.get("/api/batch/library").json()["styles"]
    assert [s["id"] for s in again] == first and len(again) == 3


def test_deleting_every_style_does_not_bring_the_starters_back(web):
    for s in web.get("/api/batch/library").json()["styles"]:
        assert web.delete(f"/api/batch/styles/{s['id']}").status_code == 200
    assert web.get("/api/batch/library").json()["styles"] == []


def test_redo_swaps_the_script_when_the_new_one_passes(web, monkeypatch):
    bid = web.post("/api/batch", json={"mode": "same-style", "stories": ["one", "two"], "styles": ["style-1"]}).json()["id"]
    batch.write_scripts(bid, writer=lambda story, st, refs: SCRIPT if story == "one" else "just prose")
    newer = "\n".join(f"B{n:02d} | A better line {n} for the story." for n in range(1, 8))
    seen = []
    def fake(story, st, refs):
        seen.append((story, st["id"]))
        return newer
    monkeypatch.setattr(batch, "gemini_writer", fake)
    done = web.post(f"/api/batch/{bid}/runs/run-1/redo")
    assert done.status_code == 200
    run = done.json()["runs"][0]
    assert run["status"] == "handed-off" and run["script"] == newer and run["error"] == ""
    assert seen == [("one", "style-1")]                                # only that run was written
    assert done.json()["runs"][1]["status"] == "empty"                 # the other run was not touched
    folder = paths.DATA / "handoff" / f"{bid}-run-1"
    assert (folder / "SCRIPT.md").read_text().startswith("B01 | A better line 1")


def test_a_failing_writer_leaves_the_old_script_and_handoff_alone(web, monkeypatch):
    bid = web.post("/api/batch", json={"mode": "same-style", "stories": ["one"], "styles": ["style-1"]}).json()["id"]
    batch.write_scripts(bid, writer=lambda story, st, refs: SCRIPT)
    before = web.get("/api/batch").json()[0]["runs"][0]
    def down(story, st, refs):
        raise batch.WriterFailed("Gemini did not answer (URLError).")
    monkeypatch.setattr(batch, "gemini_writer", down)
    r = web.post(f"/api/batch/{bid}/runs/run-1/redo")
    assert r.status_code == 422 and r.json()["error"] == "Gemini did not answer (URLError)."
    assert web.get("/api/batch").json()[0]["runs"][0] == before
    assert (paths.DATA / "handoff" / f"{bid}-run-1" / "SCRIPT.md").read_text().startswith("B01 | Line number 1")
    monkeypatch.setattr(batch, "gemini_writer", lambda story, st, refs: "just prose")     # a bad script is refused too
    assert web.post(f"/api/batch/{bid}/runs/run-1/redo").status_code == 422
    assert web.get("/api/batch").json()[0]["runs"][0] == before


def test_redo_refuses_an_empty_run_and_a_built_run(web, monkeypatch):
    bid = web.post("/api/batch", json={"mode": "same-style", "stories": ["one", "two"], "styles": ["style-1"]}).json()["id"]
    batch.write_scripts(bid, writer=lambda story, st, refs: SCRIPT if story == "one" else "just prose")
    monkeypatch.setattr(batch, "gemini_writer", lambda story, st, refs: SCRIPT)
    assert web.post(f"/api/batch/{bid}/runs/run-2/redo").status_code == 422          # empty: nothing to redo
    monkeypatch.setattr(batch.paths, "project", lambda slug: None)
    assert web.post(f"/api/batch/{bid}/runs/run-1/link", json={"slug": "demo"}).json()["runs"][0]["status"] == "done"
    assert web.post(f"/api/batch/{bid}/runs/run-1/redo").status_code == 422          # built: refused


def test_two_first_requests_at_once_seed_exactly_three_styles(web, tmp_path):
    import threading
    (paths.DATA / "batch" / "styles.json").unlink(missing_ok=True)
    gate = threading.Barrier(2)
    got = []
    def first():
        gate.wait()
        got.append(len(batch.styles()))
    threads = [threading.Thread(target=first) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert got == [3, 3]
    assert len(batch._read("styles")) == 3


def test_downloads_copy_the_newest_export_and_never_overwrite(web, tmp_path):
    out = paths.ENGINE / "out" / "demo" / "studio"
    out.mkdir(parents=True)
    (out / "a.mp4").write_bytes(b"1111")
    assert web.get("/api/downloads").json()["exports"][0]["slug"] == "demo"
    first = web.post("/api/downloads/save", json={"slugs": ["demo"]}).json()
    assert (tmp_path / "dl" / "demo-a.mp4").read_bytes() == b"1111" and len(first["files"]) == 1
    web.post("/api/downloads/save", json={"slugs": ["demo"]})          # same file again: no copy
    assert len(list((tmp_path / "dl").iterdir())) == 1
    z = web.post("/api/downloads/save", json={"slugs": ["demo"], "zip": True}).json()
    assert z["files"][0].endswith(".zip")
    assert web.post("/api/downloads/save", json={"slugs": ["missing"]}).status_code == 404

