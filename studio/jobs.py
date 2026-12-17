"""One slow job at a time, so exports and previews never pile up."""
from __future__ import annotations

import itertools, threading, traceback
from concurrent.futures import ThreadPoolExecutor

_pool = ThreadPoolExecutor(1)
_ids = itertools.count(1)
_lock = threading.Lock()
_jobs: dict[int, dict] = {}


def start(key: str, work) -> dict:
    """Run work() in the queue. Asking again for a job that is still waiting or running returns that job."""
    with _lock:
        for j in _jobs.values():
            if j["key"] == key and j["state"] in ("waiting", "running"):
                return dict(j)
        j = {"id": next(_ids), "key": key, "state": "waiting", "result": None, "error": None}
        _jobs[j["id"]] = j
        for old in list(_jobs)[:-200]:
            if _jobs[old]["state"] in ("done", "failed"):
                del _jobs[old]
        snapshot = dict(j)

    def run():
        j["state"] = "running"
        try:
            j["result"] = work()
            j["state"] = "done"
        except Exception as e:
            traceback.print_exc()
            j["error"] = str(e) or type(e).__name__
            j["state"] = "failed"
    _pool.submit(run)
    return snapshot


def get(job_id: int) -> dict | None:
    j = _jobs.get(job_id)
    return dict(j) if j else None
