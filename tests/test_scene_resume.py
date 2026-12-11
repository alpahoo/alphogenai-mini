"""
Multi-scene jobs survive a Modal restart without paying twice for finished scenes.

Seen on job 53be793c (25 Nov 2026): the orchestrator was preempted, the loop
started again from scene 1 and the job took 1 h 37 instead of about 1 h.

No GPU, no network. Run: python -m pytest tests/test_scene_resume.py -v
"""
from __future__ import annotations

import ast
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import modal_app.engines as engines  # noqa: E402
import modal_app.video_pipeline as vp  # noqa: E402
from modal_app.utils.scene_resume import RUN_KEY, finished_scenes, stamp_finished  # noqa: E402

RUN = "fc-run-1"
SOURCE = (Path(__file__).resolve().parents[1] / "modal_app" / "video_pipeline.py").read_text(encoding="utf-8-sig")


def row(idx, status="done", url="https://r2/clip.mp4", run=RUN, fallback=False, **extra):
    metadata = dict(extra)
    if run:
        metadata[RUN_KEY] = {"id": run, "fallback": fallback}
    return {"scene_index": idx, "status": status, "clip_url": url, "metadata": metadata}


class FinishedScenesTests(unittest.TestCase):
    def test_keeps_only_scenes_this_run_finished(self):
        rows = [row(0), row(1, fallback=True), row(2, status="generating"), row(3, url=None),
                row(4, run="fc-older-run"), row(5, run=None)]
        self.assertEqual(finished_scenes(rows, RUN), {
            0: {"clip_url": "https://r2/clip.mp4", "fallback": False},
            1: {"clip_url": "https://r2/clip.mp4", "fallback": True},
        })

    def test_nothing_is_reused_without_a_run_id(self):
        # A missing id must never match a missing stamp.
        for run_id in (None, ""):
            self.assertEqual(finished_scenes([row(0), row(1, run=None)], run_id), {})

    def test_malformed_metadata_is_ignored(self):
        for metadata in (None, "text", [], {RUN_KEY: RUN}, {RUN_KEY: None}):
            broken = {"scene_index": 0, "status": "done", "clip_url": "u", "metadata": metadata}
            self.assertEqual(finished_scenes([broken], RUN), {})
        self.assertEqual(finished_scenes(None, RUN), {})

    def test_stamp_keeps_other_metadata_and_does_not_mutate_it(self):
        original = {"retries": 2}
        self.assertEqual(stamp_finished(original, RUN, True), {"retries": 2, RUN_KEY: {"id": RUN, "fallback": True}})
        self.assertEqual(original, {"retries": 2})
        self.assertEqual(stamp_finished(None, RUN, False), {RUN_KEY: {"id": RUN, "fallback": False}})


class MultiSceneRestartTests(unittest.TestCase):
    """Drives the real generate_multi_scene against an in-memory job_scenes table."""

    def setUp(self):
        self.table = {i: row(i, status="pending", url=None, run=None, note="keep") for i in range(3)}
        self.generated = []
        self.fallback_on = set()
        self.interrupt_on = None

    def run_job(self, run_id, rows_readable=True):
        def generate(engine_key, prompt, job_id, **kwargs):
            idx = int(job_id[-2:])
            if self.interrupt_on == idx:
                self.interrupt_on = None
                raise KeyboardInterrupt  # what Modal sends when it preempts a container
            self.generated.append(idx)
            return b"mp4", ("wan_i2v" if idx in self.fallback_on else engine_key)

        def update_scene(job_id, idx, **fields):
            self.table[idx] = {**self.table[idx], **fields}

        client = MagicMock()
        query = client.table.return_value.select.return_value.eq.return_value.execute
        if rows_readable:
            query.side_effect = lambda: MagicMock(data=[dict(r) for r in self.table.values()])
        else:
            query.side_effect = RuntimeError("database unavailable")

        scenes = [{"scene_index": i, "prompt": f"scene {i}", "duration_sec": 5} for i in range(3)]
        with patch.object(engines, "init_engines"), \
                patch.object(engines, "select_engine", return_value="ltx_2_5"), \
                patch.object(engines, "generate_with_fallback", side_effect=generate), \
                patch.object(vp, "get_supabase_client", return_value=client), \
                patch.object(vp, "update_scene", side_effect=update_scene), \
                patch.object(vp, "update_job"), \
                patch.object(vp, "_touch_rows"), \
                patch.object(vp, "upload_to_r2", side_effect=lambda b, job, suffix="": f"https://r2/{job}{suffix}.mp4"):
            return vp.generate_multi_scene.local("job-1", scenes, "pro", "ltx_2_5", None, "9:16", run_id=run_id)

    URLS = [f"https://r2/job-1_scene_{i:02d}.mp4" for i in range(3)]

    def test_restart_generates_only_the_missing_scenes_in_order(self):
        self.interrupt_on = 2
        with self.assertRaises(KeyboardInterrupt):
            self.run_job(RUN)
        self.assertEqual(self.generated, [0, 1])

        result = self.run_job(RUN)  # Modal restarts the same input
        self.assertEqual(self.generated, [0, 1, 2])
        self.assertEqual(result, {"clip_urls": self.URLS, "any_fallback": False})

    def test_fallback_of_a_reused_scene_is_remembered(self):
        # It decides the job's engine_used and cost.
        self.fallback_on = {0}
        self.interrupt_on = 1
        with self.assertRaises(KeyboardInterrupt):
            self.run_job(RUN)
        self.assertTrue(self.run_job(RUN)["any_fallback"])
        self.assertEqual(self.generated, [0, 1, 2])

    def test_a_restart_after_every_scene_generates_nothing(self):
        self.run_job(RUN)
        result = self.run_job(RUN)
        self.assertEqual(self.generated, [0, 1, 2])
        self.assertEqual(result["clip_urls"], self.URLS)

    def test_a_new_run_of_the_same_job_regenerates_everything(self):
        self.run_job(RUN)
        self.run_job("fc-run-2")
        self.assertEqual(self.generated, [0, 1, 2, 0, 1, 2])

    def test_without_a_run_id_it_behaves_as_before(self):
        # Calls from a version deployed before this change carry no run_id.
        self.run_job(None)
        self.run_job(None)
        self.assertEqual(self.generated, [0, 1, 2, 0, 1, 2])
        self.assertNotIn(RUN_KEY, self.table[0]["metadata"])

    def test_unreadable_rows_generate_everything_and_leave_metadata_alone(self):
        self.run_job(RUN, rows_readable=False)
        self.assertEqual(self.generated, [0, 1, 2])
        self.assertEqual(self.table[0]["status"], "done")
        self.assertEqual(self.table[0]["metadata"], {"note": "keep"})

    def test_existing_scene_metadata_is_kept(self):
        self.run_job(RUN)
        self.assertEqual(self.table[1]["metadata"], {"note": "keep", RUN_KEY: {"id": RUN, "fallback": False}})


class DefinitionTests(unittest.TestCase):
    def functions(self):
        return {n.name: n for n in ast.parse(SOURCE).body if isinstance(n, ast.FunctionDef)}

    def app_function_settings(self, node):
        for d in node.decorator_list:
            if isinstance(d, ast.Call) and ast.unparse(d.func) == "app.function":
                return {k.arg: ast.unparse(k.value) for k in d.keywords}
        return None

    def test_both_orchestrators_are_non_preemptible(self):
        functions = self.functions()
        for name in ("generate_video_complete", "generate_multi_scene"):
            self.assertEqual(self.app_function_settings(functions[name])["nonpreemptible"], "True", name)

    def test_no_gpu_function_uses_it(self):
        # Modal refuses nonpreemptible on GPU functions: the deployment would fail.
        for name, node in self.functions().items():
            settings = self.app_function_settings(node) or {}
            self.assertFalse("gpu" in settings and "nonpreemptible" in settings, name)

    def test_the_orchestrator_passes_its_own_call_id(self):
        body = ast.unparse(self.functions()["generate_video_complete"])
        self.assertIn("run_id=modal.current_function_call_id()", body)


if __name__ == "__main__":
    unittest.main()
