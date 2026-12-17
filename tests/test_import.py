"""The promise of the import: what you hear does not change, and the original files are never touched."""
import hashlib, shutil

import numpy as np
import pytest

from studio import cues, importer
from studio.paths import Project, project, sfx


def digest(p):
    files = [f for f in p.dir.rglob("*") if f.is_file() and "sfx_" not in str(f.relative_to(p.dir)) and "__pycache__" not in f.parts] + [p.old_mix]
    return {str(f): hashlib.sha256(f.read_bytes()).hexdigest() for f in files}


@pytest.fixture
def fresh(monkeypatch, tmp_path):
    """The real project, but its new files land in tmp_path."""
    monkeypatch.setattr(Project, "clips", property(lambda s: tmp_path / "clips"))
    monkeypatch.setattr(Project, "timeline", property(lambda s: tmp_path / "t.json"))
    real = (sfx.load_mc_sfx, sfx.elevenlabs_sfx, sfx.mix_audio)
    yield tmp_path
    sfx.load_mc_sfx, sfx.elevenlabs_sfx, sfx.mix_audio = real


@pytest.mark.parametrize("slug,editable,total", [("which-one-saves-you", 124, 124), ("frozen-ocean", 106, 108)])
def test_import_keeps_the_mix(fresh, slug, editable, total):
    p = project(slug)
    before = digest(p)
    real_mix = sfx.mix_audio
    t = importer.import_sound_py(p, p.clips)
    sfx.mix_audio = real_mix
    assert len(t.cues) == total
    assert sum(c.source.kind != "clip" for c in t.cues) == editable
    t = cues.Timeline.model_validate_json(cues.dumps(t))           # through the file format, as the app does
    a, b = sfx.decode(cues.render(p, t, fresh / "mix.wav")), sfx.decode(p.old_mix)
    assert a.shape == b.shape
    assert np.abs(a - b).max() <= (0 if editable == total else 1.01 / 32768)
    assert digest(p) == before


def test_a_script_that_mixes_by_itself_is_not_run():
    p = project("mc-two-nines")
    before = digest(p)
    assert not importer.importable(p)
    assert importer.locked(p, 38.9).voice.kind == "lockedMix"
    assert digest(p) == before


def test_lanes_never_overlap(fresh):
    mk = lambda i, f: cues.Cue(id=f"a{i}", frame=f, source={"kind": "mc", "path": "x.ogg"})
    cs = [mk(0, 0), mk(1, 5), mk(2, 10), mk(3, 12)]
    assert [c.lane for c in importer.assign_lanes(cs, [10, 20, 11, 15])] == [0, 1, 0, 0]
