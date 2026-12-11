"""
Wan videos get their soundtrack, and a job says so when they do not.

Until Dec 2026 every Wan job was delivered silent: an import inside the orchestrator
made the audio function a local name, both paths failed on it, and the failure was only
printed. Nothing in the job showed it.

No GPU, no network. Run: python -m pytest tests/test_wan_audio.py -v
"""
from __future__ import annotations

import ast
import contextlib
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import modal_app.engines as engines  # noqa: E402
import modal_app.video_pipeline as vp  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
TREE = ast.parse((ROOT / "modal_app" / "video_pipeline.py").read_text(encoding="utf-8-sig"))


class FakeJobs:
    """Just enough of the Supabase client for one row of `jobs`."""

    def __init__(self, **row):
        self.row = row
        self.unreadable = False

    def table(self, name):
        assert name == "jobs", name
        return self

    def select(self, *_):
        return self

    eq = select
    single = select

    def execute(self):
        if self.unreadable:
            raise RuntimeError("database unavailable")
        return MagicMock(data=dict(self.row))


class OrchestratorTests(unittest.TestCase):
    """Drives the real generate_video_complete, single-scene and multi-scene."""

    def setUp(self):
        self.jobs = FakeJobs(
            storyboard=[{"duration_sec": 5}], plan="premium", aspect_ratio="9:16",
            audio_mode="auto", audio_prompt=None, metadata={"keep": 1},
        )
        self.stages = []
        self.generate_music = MagicMock()
        self.generate_music.remote.return_value = b"mp3"
        self.mux_audio = MagicMock()
        self.mux_audio.remote.return_value = b"muxed"
        self.sentry = MagicMock()
        self.has_audio = False
        self.music_enabled = True
        self.engine = "wan_i2v"
        self.upload_error = None

    def run_job(self):
        def update_job(job_id, **fields):
            self.jobs.row.update(fields)
            self.stages.append(fields.get("current_stage"))

        def upload(data, job_id, suffix="", extension="mp4", **_):
            if self.upload_error and suffix == self.upload_error:
                raise RuntimeError("R2 is down")
            return f"https://r2/{job_id}{suffix}.{extension}"

        scenes = len(self.jobs.row["storyboard"])
        multi = MagicMock()
        multi.remote.return_value = {
            "clip_urls": [f"u{i}" for i in range(scenes)],
            "any_fallback": self.engine == "wan_i2v",
        }
        assemble = MagicMock()
        assemble.remote.return_value = b"assembled"
        with contextlib.ExitStack() as stack:
            for target, name, value in [
                (engines, "init_engines", MagicMock()),
                (engines, "select_engine", MagicMock(return_value=self.engine)),
                (engines, "generate_with_fallback", MagicMock(return_value=(b"clip", self.engine))),
                (vp, "get_supabase_client", lambda: self.jobs),
                (vp, "update_job", update_job),
                (vp, "update_scene", MagicMock()),
                (vp, "_Heartbeat", lambda *a: contextlib.nullcontext()),
                (vp, "enforce_aspect_ratio", lambda data, *a: data),
                (vp, "upload_to_r2", upload),
                (vp, "generate_multi_scene", multi),
                (vp, "assemble_scenes", assemble),
                (vp, "generate_music", self.generate_music),
                (vp, "mux_audio", self.mux_audio),
                (vp, "_is_musicgen_enabled", lambda: self.music_enabled),
                (vp, "_has_audio_stream", lambda data: self.has_audio),
                (vp, "_probe_video_duration", lambda data: 5.0625),
                (vp, "_report_sentry", self.sentry),
                (vp.modal, "current_function_call_id", lambda: "fc-1"),
            ]:
                stack.enter_context(patch.object(target, name, value))
            return vp.generate_video_complete.local("job-1", "a red car")

    @property
    def outcome(self):
        return self.jobs.row["metadata"].get("background_audio")

    def both_paths(self):
        for scenes, silent, voiced in [
            (1, "https://r2/job-1.mp4", "https://r2/job-1_final.mp4"),
            (2, "https://r2/job-1_final.mp4", "https://r2/job-1_with_audio.mp4"),
        ]:
            with self.subTest(scenes=scenes):
                self.setUp()
                self.jobs.row["storyboard"] = [{"duration_sec": 5}] * scenes
                yield silent, voiced

    def assert_delivered_silent(self, silent):
        row = self.jobs.row
        self.assertEqual(row["status"], "done")
        self.assertEqual(row["current_stage"], "completed")
        self.assertEqual(row["video_url"], silent)
        self.assertEqual(row["output_url_final"], silent)
        self.assertNotIn("audio_url", row)
        self.assertEqual(row["metadata"]["keep"], 1)

    def test_wan_video_is_delivered_with_sound(self):
        for silent, voiced in self.both_paths():
            result = self.run_job()
            row = self.jobs.row
            # More than the 5.06 s of the clip: the end of a track is silent.
            (music_prompt, seconds), _ = self.generate_music.remote.call_args
            self.assertEqual(seconds, 30)
            self.assertIn("instrumental", music_prompt)
            self.assertEqual(self.mux_audio.remote.call_args.args[1], b"mp3")
            self.assertEqual(self.mux_audio.remote.call_args.kwargs, {"fit_seconds": 5.0625})
            self.assertEqual(row["status"], "done")
            self.assertEqual(row["video_url"], silent)
            self.assertEqual(row["output_url_final"], voiced)
            self.assertEqual(row["audio_url"], "https://r2/job-1_audio.mp3")
            self.assertEqual(row["metadata"], {"keep": 1, "background_audio": {"status": "done"}})
            self.assertEqual(result["video_url"], voiced)
            self.assertIn("generating_audio", self.stages)
            self.sentry.assert_not_called()

    def test_failed_generation_is_recorded_and_does_not_block_the_video(self):
        for silent, _ in self.both_paths():
            self.generate_music.remote.side_effect = ValueError("CUDA out of memory")
            self.run_job()
            self.assert_delivered_silent(silent)
            self.assertEqual(self.outcome, {
                "status": "failed", "step": "generate", "error": "ValueError: CUDA out of memory"})
            self.sentry.assert_called_once()

    def test_each_later_step_is_named_when_it_fails(self):
        self.mux_audio.remote.side_effect = RuntimeError("ffmpeg mux failed")
        self.run_job()
        self.assert_delivered_silent("https://r2/job-1.mp4")
        self.assertEqual(self.outcome["step"], "mux")

        for suffix, step in [("_audio", "upload_audio"), ("_final", "upload_video")]:
            self.setUp()
            self.upload_error = suffix
            self.run_job()
            self.assert_delivered_silent("https://r2/job-1.mp4")
            self.assertEqual(self.outcome["step"], step)

    def test_recorded_error_is_short(self):
        self.generate_music.remote.side_effect = ValueError("x" * 5000)
        self.run_job()
        self.assertEqual(len(self.outcome["error"]), 300)

    def test_job_without_audio_stays_silent(self):
        # Voice jobs are stored as "none": ambience would cover the voice.
        for silent, _ in self.both_paths():
            self.jobs.row["audio_mode"] = "none"
            self.run_job()
            self.generate_music.remote.assert_not_called()
            self.assert_delivered_silent(silent)
            self.assertEqual(self.outcome, {"status": "skipped", "reason": "audio_mode_none"})

    def test_custom_audio_description_is_used(self):
        self.jobs.row.update(audio_mode="custom", audio_prompt="calm piano")
        self.run_job()
        self.generate_music.remote.assert_called_once_with("calm piano", 30)

    def test_auto_mode_follows_the_mood_of_the_prompt(self):
        with patch.dict(self.jobs.row, {"audio_mode": None}):  # rows older than audio_mode
            with patch.object(vp, "_derive_music_prompt", return_value="tags") as derive:
                self.run_job()
        derive.assert_called_once_with("a red car", None, "auto")
        self.generate_music.remote.assert_called_once_with("tags", 30)

    def test_music_disabled_in_the_admin_stays_silent(self):
        for silent, _ in self.both_paths():
            self.music_enabled = False
            self.run_job()
            self.generate_music.remote.assert_not_called()
            self.assert_delivered_silent(silent)
            self.assertEqual(self.outcome, {"status": "skipped", "reason": "music_disabled"})

    def test_native_sound_of_a_mixed_job_is_not_replaced(self):
        self.jobs.row["storyboard"] = [{"duration_sec": 5}] * 2
        self.has_audio = True
        self.run_job()
        self.generate_music.remote.assert_not_called()
        self.assert_delivered_silent("https://r2/job-1_final.mp4")
        self.assertEqual(self.outcome, {"status": "skipped", "reason": "video_has_audio"})

    def test_other_engines_are_left_alone(self):
        self.engine = "ltx_2_5"
        for silent, _ in self.both_paths():
            self.engine = "ltx_2_5"
            self.run_job()
            self.generate_music.remote.assert_not_called()
            self.assert_delivered_silent(silent)
            self.assertIsNone(self.outcome)


class MusicLengthTests(unittest.TestCase):
    def test_the_silent_end_of_the_track_falls_after_the_video(self):
        for video, music in [(5.06, 30), (20, 30), (20.1, 31), (60, 70)]:
            self.assertEqual(vp._music_seconds(video), music)


class OutcomeTests(unittest.TestCase):
    def record(self, jobs):
        with patch.object(vp, "get_supabase_client", lambda: jobs), patch.object(vp, "update_job") as update:
            vp._record_audio_outcome("job-1", {"status": "done"}, audio_url="u")
        return update.call_args.kwargs

    def test_metadata_that_cannot_be_read_is_not_overwritten(self):
        jobs = FakeJobs(metadata={"keep": 1})
        jobs.unreadable = True
        self.assertEqual(self.record(jobs), {"audio_url": "u"})

    def test_missing_metadata_is_created(self):
        self.assertEqual(self.record(FakeJobs(metadata=None)),
                         {"audio_url": "u", "metadata": {"background_audio": {"status": "done"}}})


class MuxTests(unittest.TestCase):
    def command(self, **kwargs):
        def run(cmd, **_):
            Path(cmd[-1]).write_bytes(b"muxed")
            return MagicMock(returncode=0)

        with patch("subprocess.run", side_effect=run) as spy:
            self.assertEqual(vp.mux_audio.local(b"v", b"a", **kwargs), b"muxed")
        return spy.call_args.args[0]

    def test_fitting_repeats_the_audio_and_fades_it_out(self):
        cmd = self.command(fit_seconds=5.0625)
        loop = cmd.index("-stream_loop")
        self.assertEqual(cmd[loop:loop + 3], ["-stream_loop", "-1", "-i"])
        self.assertTrue(cmd[loop + 3].endswith("audio.mp3"))  # not the video
        self.assertIn("-shortest", cmd)  # otherwise an endless loop
        self.assertIn("afade=t=out:st=4.062:d=1", cmd)

    def test_fade_of_a_very_short_video_starts_at_zero(self):
        self.assertIn("afade=t=out:st=0.000:d=1", self.command(fit_seconds=0.5))

    def test_existing_callers_are_unchanged(self):
        for cmd in (self.command(), self.command(music_volume=0.3)):
            self.assertNotIn("-stream_loop", cmd)
            self.assertNotIn("-af", cmd)


class SourceTests(unittest.TestCase):
    def test_no_function_shadows_a_function_of_the_module(self):
        # The original bug: `import generate_audio` far down in a function makes the
        # name local to all of it, so the module's function is out of reach.
        top = {n.name for n in TREE.body if isinstance(n, (ast.FunctionDef, ast.ClassDef))}
        for function in [n for n in TREE.body if isinstance(n, ast.FunctionDef)]:
            for node in ast.walk(function):
                if isinstance(node, (ast.Import, ast.ImportFrom)):
                    names = {a.asname or a.name for a in node.names}
                    self.assertFalse(names & top, f"{function.name} (line {node.lineno}) shadows {names & top}")

    def test_every_local_import_names_a_module_that_exists(self):
        for node in ast.walk(TREE):
            if isinstance(node, ast.ImportFrom) and (node.module or "").startswith("modal_app."):
                path = ROOT.joinpath(*node.module.split("."))
                self.assertTrue(path.with_suffix(".py").exists() or (path / "__init__.py").exists(),
                                f"line {node.lineno}: {node.module} does not exist")


if __name__ == "__main__":
    unittest.main()
