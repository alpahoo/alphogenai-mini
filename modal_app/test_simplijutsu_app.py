"""Free regressions for the SimpliJutsu runtime: no remote call, no GPU."""
import asyncio
import importlib
import json
import sys
import time
import unittest
from unittest.mock import Mock, patch

from fastapi.testclient import TestClient

from modal_app.comfy.transfer import output_frames, receive_output
from modal_app.simplijutsu import jobs

with patch.dict("os.environ", {"H3_MODAL_REGION": "eu"}):
    runtime = importlib.import_module("modal_app.simplijutsu_app")
OWNER = "11111111-1111-4111-8111-111111111111"
MP4 = b"\0\0\0\x18ftypisom" + b"x" * 40


def params(**changes):
    return {"mode": "people", "clip_path": f"{OWNER}/simplijutsu/x/clip.MOV", "start": 1.5, "seconds": 10,
            "pictures_json": json.dumps([f"{OWNER}/simplijutsu/x/a.png", f"{OWNER}/simplijutsu/x/face.jpg"]), "sentence": "the man in the red coat",
            "size": "768p", "remove_background": True, "green_screen": False, "seed": 7, **changes}


class JobTests(unittest.TestCase):
    def test_saved_fields_become_a_job(self):
        job, paths = runtime.job_from(params(), OWNER)
        self.assertEqual(job["clip"], {"file": "clip.mov", "start": 1.5, "seconds": 10})
        self.assertEqual((job["pictures"], job["removeBackground"]), (["picture_1.png", "picture_2.jpg"], True))
        self.assertEqual(paths["picture_2.jpg"], f"{OWNER}/simplijutsu/x/face.jpg")

    def test_refused_before_any_gpu(self):
        other = OWNER.replace("1", "2")
        for change in (
            {"mode": "video"}, {"seconds": 31}, {"seconds": 3.9}, {"mode": "restyle", "size": "512p", "pictures_json": params()["pictures_json"]},
            {"start": -1}, {"start": float("nan")}, {"seconds": True}, {"size": "720p"}, {"sentence": "  "}, {"sentence": "x" * 3001}, {"seed": -1}, {"seed": 1.5},
            {"pictures_json": "[]"}, {"remove_background": "yes"}, {"clip_path": f"{other}/simplijutsu/x/clip.mp4"},
            {"clip_path": f"{OWNER}/simplijutsu/../{other}/clip.mp4"}, {"clip_path": f"{OWNER}/simplijutsu/x/clip.exe"},
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                runtime.job_from(params(**change), OWNER)

    def test_time_limits_fit_inside_each_other(self):
        longest = max(jobs.time_limit(runtime.job_from(params(seconds=30, size=size), OWNER)[0]) for size in jobs.H3_SIZES)
        self.assertEqual(longest, jobs.LONGEST_RENDER_SECONDS)
        self.assertLess(longest, runtime.EXECUTOR_TIMEOUT_SECONDS)
        self.assertLess(runtime.START_WINDOW_SECONDS + longest + 20 + runtime.TRANSFER_MARGIN_SECONDS, runtime.BROKER_TIMEOUT_SECONDS)


class RenderTests(unittest.TestCase):
    def test_late_start_is_refused_before_any_work(self):
        with patch("modal.current_function_call_id", return_value="fc-1"), patch("subprocess.Popen") as popen:
            frames = runtime.render.local({}, time.time() - 1)
            self.assertEqual(next(frames), {"call_id": "fc-1"})
            with self.assertRaisesRegex(TimeoutError, "EXECUTOR_START_EXPIRED"):
                next(frames)
            popen.assert_not_called()

    def drive(self, script, comfy=None, seconds=30):
        progress, steps = [], runtime.drive([sys.executable, "-c", script], {"mode": "é"}, comfy or Mock(poll=lambda: None), seconds)
        while True:
            try:
                progress.append(next(steps))
            except StopIteration as end:
                return progress, end.value

    def test_progress_then_result(self):
        script = 'import sys,json; json.load(sys.stdin); print(json.dumps({"progress": {"part": 1}}), flush=True); print(json.dumps({"result": {"handle": "x"}}))'
        self.assertEqual(self.drive(script), ([{"progress": {"part": 1}}], {"handle": "x"}))

    def test_failures_keep_only_a_code(self):
        failed = 'import json; print(json.dumps({"error": {"code": "prompt_refused", "message": "private words"}}))'
        with self.assertRaises(runtime.DriverError) as caught, patch("builtins.print"):
            self.drive(failed)
        self.assertEqual(runtime.error_code(caught.exception), "PROMPT_REFUSED")
        with self.assertRaises(runtime.DriverError) as caught, patch("builtins.print"):
            self.drive("pass")
        self.assertEqual(runtime.error_code(caught.exception), "RENDER_FAILED")
        self.assertEqual(runtime.DriverError("RuntimeError").code, "RUNTIME_ERROR")

    def test_a_stuck_or_orphan_driver_is_stopped(self):
        started = time.time()
        with self.assertRaisesRegex(RuntimeError, "COMFY_STOPPED"):
            self.drive("import time; time.sleep(60)", comfy=Mock(poll=lambda: 1))
        with self.assertRaisesRegex(RuntimeError, "GPU_EXECUTION_TIMEOUT"):
            self.drive("import time; time.sleep(60)", seconds=0)
        self.assertLess(time.time() - started, 20)


class TransferTests(unittest.TestCase):
    async def stream(self):
        yield {"progress": {"part": 1}}
        yield {"progress": {"part": 2}}
        for frame in output_frames({"mp4": MP4, "generation_seconds": 3}):
            yield frame

    def test_progress_comes_before_the_file(self):
        seen = []
        self.assertEqual(asyncio.run(receive_output(self.stream(), seen.append))["mp4"], MP4)
        self.assertEqual(seen, [{"part": 1}, {"part": 2}])

    def test_other_runtimes_still_refuse_progress(self):
        with self.assertRaises(ValueError):
            asyncio.run(receive_output(self.stream()))


class CancelTests(unittest.TestCase):
    def test_a_cancelled_run_stops_the_gpu_before_giving_up(self):
        stopped = []

        async def work():
            try:
                await asyncio.sleep(60)
            finally:
                await asyncio.sleep(0.05)
                stopped.append(True)

        answers = iter([True, RuntimeError("database"), False])

        def still_running():
            answer = next(answers)
            if isinstance(answer, Exception):
                raise answer
            return answer

        with patch("builtins.print"), self.assertRaises(RuntimeError) as caught:
            asyncio.run(runtime.until_stopped(work(), still_running, 0.01))
        self.assertEqual((runtime.error_code(caught.exception), stopped), ("RUN_CANCELLED", [True]))

    def test_a_finished_or_failed_render_goes_through(self):
        async def work(error=None):
            await asyncio.sleep(0.03)
            if error:
                raise error
            return {"mp4": MP4}

        self.assertEqual(asyncio.run(runtime.until_stopped(work(), lambda: True, 0.01)), {"mp4": MP4})
        with self.assertRaisesRegex(ValueError, "INCOMPLETE_OUTPUT"):
            asyncio.run(runtime.until_stopped(work(ValueError("INCOMPLETE_OUTPUT")), lambda: True, 0.01))


class SiteTests(unittest.TestCase):
    def test_only_the_site_can_start_a_run(self):
        client = TestClient(runtime.site_api)
        with patch.dict("os.environ", {"MODELJUTSU_DISPATCH_SECRET": "s" * 32}), patch.object(runtime.broker, "spawn") as spawn:
            self.assertEqual(client.post("/", json={"run_id": OWNER}).status_code, 401)
            self.assertEqual(client.post("/", json={"run_id": "x"}, headers={"x-comfy-secret": "s" * 32}).status_code, 400)
            self.assertEqual(client.post("/", content="{", headers={"x-comfy-secret": "s" * 32}).status_code, 400)
            spawn.assert_not_called()
            self.assertEqual(client.post("/", json={"run_id": OWNER}, headers={"x-comfy-secret": "s" * 32}).status_code, 200)
            spawn.assert_called_once_with(OWNER)
        with patch.dict("os.environ", {"MODELJUTSU_DISPATCH_SECRET": ""}):
            self.assertEqual(client.post("/", json={"run_id": OWNER}, headers={"x-comfy-secret": ""}).status_code, 401)


if __name__ == "__main__":
    unittest.main()
