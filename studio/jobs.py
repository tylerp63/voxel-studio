"""One slow job at a time, so exports and previews never pile up."""
from __future__ import annotations

import itertools, threading, traceback
from concurrent.futures import ThreadPoolExecutor

_pool = ThreadPoolExecutor(1)
_ids = itertools.count(1)
_lock = threading.Lock()
_jobs: dict[int, dict] = {}
_here = threading.local()


def report(note: str, progress: float | None = None) -> None:
    """Called from inside a job: what it is doing now, and how far it is (0 to 1). Outside a job it does nothing."""
    if j := getattr(_here, "job", None):
        j["note"], j["progress"] = note, None if progress is None else min(1.0, max(0.0, progress))


def start(key: str, work) -> dict:
    """Run work() in the queue. Asking again for a job that is still waiting or running returns that job."""
    with _lock:
        for j in _jobs.values():
            if j["key"] == key and j["state"] in ("waiting", "running"):
                return dict(j)
        j = {"id": next(_ids), "key": key, "state": "waiting", "result": None, "error": None, "note": "", "progress": None}
        _jobs[j["id"]] = j
        for old in list(_jobs)[:-200]:
            if _jobs[old]["state"] in ("done", "failed"):
                del _jobs[old]
        snapshot = dict(j)

    def run():
        j["state"], _here.job = "running", j
        try:
            j["result"] = work()
            j["state"] = "done"
        except Exception as e:
            traceback.print_exc()
            j["error"] = str(e) or type(e).__name__
            j["state"] = "failed"
    _pool.submit(run)
    return snapshot


def done(result) -> dict:
    """The same answer as start(), for work that turned out to be finished already."""
    j = {"id": next(_ids), "key": "", "state": "done", "result": result, "error": None, "note": "", "progress": 1.0}
    with _lock:
        _jobs[j["id"]] = j
    return dict(j)


def get(job_id: int) -> dict | None:
    j = _jobs.get(job_id)
    return dict(j) if j else None


def board() -> list[dict]:
    """What the home screen shows. The spoken line and the finished file stay off this list."""
    with _lock:
        rows = [dict(j) for j in _jobs.values() if j["key"]]
    rows.sort(key=lambda j: j["id"], reverse=True)
    return [{"id": j["id"], "name": _name(j["key"]), "state": j["state"], "note": j["note"], "progress": j["progress"], "error": j["error"]} for j in rows[:40]]


def _name(key: str) -> str:
    kind, _, rest = key.partition(" ")
    names = {
        "preview": "Preview", "shot": "Shot render", "clean": "Caption-free picture", "check": "Quick test",
        "export": "Export", "speak": "New voice line", "generate": "New sound",
        "youtube-auth": "YouTube sign-in", "youtube": "YouTube private draft",
        "tiktok-auth": "TikTok sign-in", "tiktok": "TikTok inbox draft",
    }
    title = names.get(kind, "Task")
    bit = rest.split(" ", 1)[0]
    if kind in ("preview", "generate", "youtube-auth", "tiktok-auth") or not bit:
        return title
    return f"{title}: {bit}"
