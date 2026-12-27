"""Free regressions for the Model Jutsu runtime: no remote call, no GPU."""
import asyncio
import contextlib
import importlib
import io
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from modal_app.comfy.cancellable_stream import StreamError, collect_stream
from modal_app.comfy.transfer import output_frames

with patch.dict("os.environ", {"H3_MODAL_REGION": "eu"}):
    runtime = importlib.import_module("modal_app.modeljutsu_app")
CALL_ID = "fc-modeljutsu"
NODES = Path(__file__).parent / "modeljutsu" / "ComfyUI-ModelJutsu"


def node_module(name):
    """The text and piece helpers of the nodes need no ComfyUI: loaded as a small package, without its __init__."""
    import sys
    import types
    package = sys.modules.setdefault("modeljutsu_nodes", types.ModuleType("modeljutsu_nodes"))
    package.__path__ = [str(NODES)]
    return importlib.import_module(f"modeljutsu_nodes.{name}")


class ModelJutsuTests(unittest.TestCase):
    def workflow(self, **changes):
        args = {"video": "source.mp4", "photos": ["a.png", "b.png"], "sentence": "Swap", "size": 768, "seconds": 5,
                "seed": 22, "prompt_maker": False, "redraw_every_shot": False, **changes}
        return runtime.build_workflow(**args)

    def test_face_model_options_are_always_off(self):
        graph = self.workflow()
        self.assertEqual([graph["5"]["inputs"][f"big_face_{i}"] for i in range(1, 5)], [False] * 4)
        self.assertNotIn("ModelJutsuSmallFaces", [node["class_type"] for node in graph.values()])
        self.assertEqual(graph["16"]["inputs"]["video"], ["14", 0])

    def test_limits(self):
        for change in ({"seconds": 11}, {"photos": []}, {"photos": ["a", "b", "c"]}, {"size": 1080}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.workflow(**change)

    def test_time_budget_fits_the_sql_deadline(self):
        self.assertLess(runtime.collect_limit(10) + runtime.MODELJUTSU_TRANSFER_MARGIN_SECONDS,
                        runtime.MODELJUTSU_BROKER_TIMEOUT_SECONDS)
        self.assertLess(runtime.MODELJUTSU_BROKER_TIMEOUT_SECONDS, 1800)

    def test_ten_seconds_get_more_time_and_five_seconds_keep_their_limit(self):
        self.assertEqual(self.workflow(seconds=10)["6"]["inputs"]["seconds"], 10)
        self.assertEqual((runtime.execution_limit(5), runtime.min_remaining(5)), (540, 660))
        self.assertEqual((runtime.execution_limit(6), runtime.execution_limit(10)), (1200, 1200))

    def test_single_take_covers_ten_seconds_without_cuts(self):
        pieces = node_module("pieces")
        self.assertEqual(pieces.single(240), [{"start": 0, "guide": 0, "size": 243, "first": 0, "end": 240}])
        for count in range(125, 244):
            [piece] = pieces.single(count)
            self.assertEqual((piece["size"] - 5) % 17, 0)
            self.assertTrue(count <= piece["size"] < count + 17)
        self.assertIsNone(pieces.single(124))
        self.assertIsNone(pieces.single(244))
        self.assertIsNone(pieces.single(240, [100]))
        self.assertEqual(len(pieces.plan(240)), 2)

    def test_single_take_is_never_used(self):
        self.assertIs(self.workflow(seconds=10)["14"]["inputs"]["single_take"], False)
        source = Path(runtime.__file__).read_text(encoding="utf-8")
        self.assertEqual(source.count("single_take"), 1)  # No value from the site can switch it on.

    def test_the_old_hair_and_empty_times_leave_the_text(self):
        maker = node_module("maker")
        shot = {"index": 1, "start": 0.0, "end": 10.0, "start_frame": 0, "end_frame": 240}
        text = ("SETTING:\nA lot.\n\nLOOK:\nPlain.\n\nSHOTS:\n[Shot 1] <Subject 1> stands left, wet curly hair hanging over her shoulders, arms at her "
                "sides. At 00:04.750, she turns. At 00:05.250. At 00:06.250, she raises her right hand to her forehead and hair. At 00:08.000, "
                "she runs a hand through her hair, looking right.\n")
        parts, errors = maker.read_shots(text, 1, [shot], False, [[1]])
        self.assertEqual(errors, [])
        self.assertIn("stands left, arms at her sides. At 00:04.750, she turns. At 00:06.250, she raises her right hand to her forehead and hair.", parts["SHOTS"])
        self.assertIn("runs a hand through her hair, looking right.", parts["SHOTS"])

    def test_gestures_and_words_about_hair_stay(self):
        clean = node_module("maker").drop_old_hair
        for text in ("At 00:06.000, she brushes damp hair away from her eyes.", "<d>I like women with long hair</d>",
                     "She turns left, touches her long hair, then stops.", "She plays with her wet hair and looks left.",
                     "She stops, her wet hair moves in the wind.", "She walks with wet hair and a red top."):
            self.assertEqual(clean(text), text)
        self.assertEqual(clean("She lifts the cup, long hair falling on her back while she turns."), "She lifts the cup while she turns.")
        self.assertEqual(clean("She turns with wet hair hanging over her neck and shoulders and lifts her arm."), "She turns and lifts her arm.")
        self.assertEqual(clean("She walks, with long, dark hair, to the wall."), "She walks, to the wall.")

    PROMPT = "subject_definitions:\nx\n\nsummary:\nx\n\nretention_analysis:\nx\n\ndetailed_description:\nDaylight.\n[Shot 1] {}\n\noverall_soundscape:\nx\n"

    def test_a_long_shot_must_have_timed_gestures(self):
        prompting, maker = node_module("prompting"), node_module("maker")
        shot = {"index": 1, "start": 0.0, "end": 10.0, "start_frame": 0, "end_frame": 240}
        untimed = "<Subject 1> stands. She raises her hand into her hair."
        timed = "<Subject 1> stands. At 00:03.000, she turns. At 00:06.000, she raises her hand into her hair. At 00:08.500, she lowers it."
        self.assertIn("LONG", prompting.loose_shots(self.PROMPT.format(untimed), [shot])[0])
        self.assertEqual(prompting.loose_shots(self.PROMPT.format(timed), [shot]), [])
        self.assertEqual(prompting.loose_shots(self.PROMPT.format(untimed), [{**shot, "end": 5.0, "end_frame": 120}]), [])
        # With two pieces, the first one no longer hears about the later gesture.
        first = prompting.window_prompt(self.PROMPT.format(timed), 0, 124 / 24, 122 / 24)
        self.assertIn("she turns", first)
        self.assertNotIn("raises her hand", first)
        person = {"photo": {"who": "woman"}, "row": {"video_clothes": [], "video_accessories": [], "replaces": "the woman", "shots": [1]}}
        self.assertIn(" - LONG", maker.shots_message([person], [shot], 10, "", "", 24))
        self.assertNotIn(" - LONG", maker.shots_message([person], [{**shot, "end": 5.0}], 5, "", "", 24))

    def test_the_written_prompt_is_logged_and_never_fails_a_render(self):
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()) as printed:
            (Path(folder) / "prompt_00001.txt").write_text("[Shot 1] é", encoding="utf-8")
            (Path(folder) / "prompt_00002.txt").write_bytes(b"\xff")
            runtime.log_prompt(Path(folder))
            runtime.log_prompt(Path(folder) / "missing")
        self.assertIn("[Shot 1] é", printed.getvalue())
        self.assertIn("modeljutsu_prompt_unreadable", printed.getvalue())

    def test_late_start_is_refused_before_any_work(self):
        with patch("modal.current_function_call_id", return_value=CALL_ID), patch("subprocess.Popen") as popen:
            frames = runtime.swap.local({"files": {}}, time.time() - 1)
            self.assertEqual(next(frames), {"call_id": CALL_ID})
            with self.assertRaisesRegex(TimeoutError, "EXECUTOR_START_EXPIRED"):
                next(frames)
            popen.assert_not_called()

    def collect(self, frames, start_window=5):
        cancel, saved = AsyncMock(), []

        async def submit(args):
            return CALL_ID

        async def run():
            with patch("modal_app.comfy.cancellable_stream.open_stream", return_value=(submit, frames)), \
                 patch("modal_app.comfy.cancellable_stream.cancel_call", cancel):
                return await collect_stream(runtime.swap, {}, saved.append, start_window, 10)
        try:
            return asyncio.run(run())
        finally:
            self.assertEqual(saved, [CALL_ID])
            cancel.assert_awaited_once_with(CALL_ID)

    def test_large_mp4_is_delivered_in_frames(self):
        raw = b"\x00\x00\x00\x18ftyp" + b"x" * (5 * 1024 * 1024)

        async def frames():
            yield {"call_id": CALL_ID}
            for frame in output_frames({"mp4": raw, "generation_seconds": 3}):
                yield frame
        self.assertEqual(self.collect(frames)["mp4"], raw)

    def test_worker_that_never_answers_is_cancelled(self):
        async def frames():
            await asyncio.sleep(60)
            yield {}
        with self.assertRaisesRegex(StreamError, "GPU_START_TIMEOUT"):
            self.collect(frames, start_window=0.05)

    def test_error_codes(self):
        self.assertEqual(runtime.error_code(StreamError("GPU_START_TIMEOUT")), "GPU_START_TIMEOUT")
        self.assertEqual(runtime.error_code(RuntimeError("COMFY_GENERATION_FAILED")), "COMFY_GENERATION_FAILED")
        self.assertEqual(runtime.error_code(KeyError("private value")), "KEYERROR")


if __name__ == "__main__":
    unittest.main()
