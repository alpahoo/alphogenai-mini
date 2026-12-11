"""
Reuse of finished scenes when Modal restarts a multi-scene job.

When Modal preempts a container it restarts the function on the same input. Without a checkpoint the
multi-scene loop started again from scene 1: on 25 Nov 2026 job 53be793c took 1 h 37 instead of about
1 h and paid twice for scenes that were already done.

Each finished scene is now stamped, in job_scenes.metadata, with the id of the orchestrator call that
made it. A restart keeps that id, so it recognises its own scenes. A new run of the same job (retry,
edited prompt) gets a new id and never reuses anything.

Pure functions: no network, no Modal, testable anywhere.
"""
from __future__ import annotations

from typing import Any, Iterable, Optional

RUN_KEY = "modal_run"


def finished_scenes(rows: Optional[Iterable[dict]], run_id: Optional[str]) -> dict[int, dict[str, Any]]:
    """{scene_index: {"clip_url", "fallback"}} for the scenes this same run already finished."""
    if not run_id:
        return {}
    done: dict[int, dict[str, Any]] = {}
    for row in rows or []:
        metadata = row.get("metadata")
        mark = metadata.get(RUN_KEY) if isinstance(metadata, dict) else None
        if (row.get("status") == "done" and row.get("clip_url")
                and isinstance(mark, dict) and mark.get("id") == run_id):
            done[int(row["scene_index"])] = {"clip_url": row["clip_url"], "fallback": bool(mark.get("fallback"))}
    return done


def stamp_finished(metadata: Any, run_id: str, fallback: bool) -> dict[str, Any]:
    """The scene's metadata plus this run's stamp. Other keys are kept."""
    stamped = dict(metadata) if isinstance(metadata, dict) else {}
    stamped[RUN_KEY] = {"id": run_id, "fallback": bool(fallback)}
    return stamped
