"""Free regressions for the Model Jutsu runtime: no remote call, no GPU."""
import asyncio
import importlib
import time
import unittest
from unittest.mock import AsyncMock, patch

from modal_app.comfy.cancellable_stream import StreamError, collect_stream
from modal_app.comfy.transfer import output_frames

with patch.dict("os.environ", {"H3_MODAL_REGION": "eu"}):
    runtime = importlib.import_module("modal_app.modeljutsu_app")
CALL_ID = "fc-modeljutsu"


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
