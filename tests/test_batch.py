"""Batch: stories, styles, characters, script approval and downloads, through the real server."""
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


def test_library_starts_empty_and_says_gemini_is_missing(web):
    lib = web.get("/api/batch/library").json()
    assert lib["styles"] == [] and lib["writerReady"] is False and lib["maxVideos"] == 12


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

