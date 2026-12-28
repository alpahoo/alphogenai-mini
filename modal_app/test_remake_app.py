"""Free regressions for the Viggle Remake runtime: no remote call, no GPU."""
import importlib
import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import cv2
import imageio_ffmpeg
import numpy as np
from fastapi.testclient import TestClient

from modal_app.comfy.remake_limits import valid_frames
from modal_app.remake import media

with patch.dict("os.environ", {"H3_MODAL_REGION": "eu"}):
    runtime = importlib.import_module("modal_app.remake_app")
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
OWNER = "11111111-1111-4111-8111-111111111111"


def scene(width=480, height=832, person=(40, 160, 90)):
    """Textured background with a plain "person" on the left."""
    rng = np.random.default_rng(1)
    picture = cv2.resize(rng.integers(0, 255, (height // 8, width // 8, 3), np.uint8), (width, height), interpolation=cv2.INTER_CUBIC)
    cv2.rectangle(picture, (20, height // 3), (width // 2, height), person, -1)
    return picture


class WorkflowTests(unittest.TestCase):
    def graph(self, **changes):
        return runtime.build_workflow(**{"video": "s.mp4", "refs": ["a.png", "b.png"], "pins": [74, 216], "prompt": "x", "frames": 243, "seed": 0, **changes})

    def test_painted_frames_are_pinned_in_order(self):
        inputs = self.graph()["11"]["inputs"]
        self.assertEqual((inputs["pins"], inputs["ref_1"], inputs["ref_2"], inputs["frames"]), ("74, 216", ["21", 0], ["22", 0], 243))
        self.assertNotIn("ref_2", self.graph(refs=["a.png"], pins=[10])["11"]["inputs"])

    def test_refused_before_any_gpu(self):
        for change in ({"frames": 240}, {"frames": 260}, {"refs": [], "pins": []}, {"pins": [74]}, {"pins": [216, 74]}, {"pins": [74, 243]}, {"refs": list("abcde"), "pins": [1, 2, 3, 4, 5]}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.graph(**change)

    def test_time_budget_fits_the_sql_deadline(self):
        self.assertLess(runtime.COLLECT_LIMIT + runtime.TRANSFER_MARGIN_SECONDS, runtime.BROKER_TIMEOUT_SECONDS)
        self.assertLess(runtime.BROKER_TIMEOUT_SECONDS, 1800)

    def test_late_start_is_refused_before_any_work(self):
        with patch("modal.current_function_call_id", return_value="fc-1"), patch("subprocess.Popen") as popen:
            frames = runtime.swap.local({"files": {}}, time.time() - 1)
            self.assertEqual(next(frames), {"call_id": "fc-1"})
            with self.assertRaisesRegex(TimeoutError, "EXECUTOR_START_EXPIRED"):
                next(frames)
            popen.assert_not_called()

    def test_error_codes_never_carry_the_message(self):
        self.assertEqual(runtime.error_code(ValueError("SOURCE_VIDEO_TOO_SHORT")), "SOURCE_VIDEO_TOO_SHORT")
        self.assertEqual(runtime.error_code(KeyError("private value")), "KEYERROR")


class PaintTests(unittest.TestCase):
    folder = f"{OWNER}/remake/p1"

    def body(self, **changes):
        ids = ("aaaaaaaa-0000-4000-8000-000000000001", "aaaaaaaa-0000-4000-8000-000000000002")
        return {"owner": OWNER, "folder": self.folder, "photos": [f"{self.folder}/photo_1.png"], "width": 480, "height": 832,
                "pictures": [{"id": key, "source": f"{self.folder}/frame_{n}.png", "prompt": "Edit <Picture 1>", "seed": n} for n, key in enumerate(ids, 1)], **changes}

    def test_one_model_load_and_the_frame_first(self):
        graph = runtime.build_paint_workflow([{"source": "f1.png", "prompt": "a", "seed": 1}, {"source": "f2.png", "prompt": "b", "seed": 2}], ["p1.png", "p2.png"], 480, 832)
        self.assertEqual(sum(node["class_type"] == "UNETLoader" for node in graph.values()), 1)
        inputs = graph["21"]["inputs"]
        self.assertEqual([graph[inputs[f"images.image_{i}"][0]]["inputs"]["image"] for i in (1, 2, 3)], ["f2.png", "p1.png", "p2.png"])
        self.assertEqual((inputs["width"], inputs["height"], inputs["width"] % 32, inputs["height"] % 32), (1440, 2496, 0, 0))
        for jobs, photos in (([], ["p"]), ([{"source": "f", "prompt": "a", "seed": 1}], []), ([{"source": "f", "prompt": "a", "seed": 1}] * 5, ["p"])):
            with self.assertRaises(ValueError):
                runtime.build_paint_workflow(jobs, photos, 480, 832)

    def test_the_stack_is_cut_back_into_the_right_pictures(self):
        first, second = scene(), scene(person=(200, 60, 220))
        store = Store({f"{self.folder}/frame_1.png": media.encode_png(first), f"{self.folder}/frame_2.png": media.encode_png(second), f"{self.folder}/photo_1.png": b"photo"})
        seen = {}

        async def collect(function, job, on_submitted, *_):
            seen.update(job)
            on_submitted("fc-1")
            return {"png": media.encode_png(np.vstack([first, second])), "generation_seconds": 80}

        db = type("Db", (), {"storage": type("S", (), {"from_": staticmethod(lambda _: store)})})
        with patch.object(runtime, "database", return_value=db), patch("modal_app.comfy.cancellable_stream.collect_stream", collect):
            result = runtime.paint_broker.local(self.body())
        self.assertEqual((result["seconds"], sorted(seen["files"]), seen["photos"]), (80, ["frame_1.png", "frame_2.png", "photo_1.png"], ["photo_1.png"]))
        for item, original in zip(self.body()["pictures"], (first, second)):
            saved = result["pictures"][item["id"]]
            self.assertEqual(saved["alignment"]["state"], "ok")
            self.assertLess(np.abs(media.decode_image(store[saved["path"]]).astype(int) - original).max(), 2)

    def test_a_failure_reports_its_cost(self):
        from modal_app.comfy.cancellable_stream import StreamError
        for code, cost in (("GPU_START_TIMEOUT", 0), ("GPU_EXECUTION_TIMEOUT", 90)):
            async def late(function, job, on_submitted, *_):
                on_submitted("fc-1")
                clock.return_value += 90
                raise StreamError(code)
            with patch.object(runtime.time, "time", return_value=1000.0) as clock, patch.object(runtime, "database"), patch.object(runtime, "paint_job", return_value={}), \
                 patch("modal_app.comfy.cancellable_stream.collect_stream", late):
                self.assertEqual(runtime.paint_broker.local(self.body()), {"error": code, "seconds": cost})

    def test_start_checks_everything_before_spawning(self):
        with patch.object(runtime.paint_broker, "spawn") as spawn:
            spawn.return_value.object_id = "fc-9"
            self.assertEqual(runtime.paint_start(self.body()), {"task_id": "fc-9"})
            spawn.reset_mock()
            bad = self.body()["pictures"][0]
            for change in ({"photos": ["other/x.png"]}, {"folder": "other"}, {"width": 500}, {"pictures": []}, {"pictures": [{**bad, "id": "../x"}]}, {"pictures": [{**bad, "source": "other/a.png"}]}):
                with self.subTest(change=change), self.assertRaises(ValueError):
                    runtime.paint_start(self.body(**change))
            spawn.assert_not_called()

    def test_result_states(self):
        import modal
        with patch("modal.FunctionCall.from_id") as call:
            get = call.return_value.get
            for waiting in (TimeoutError(), modal.exception.TimeoutError()):
                get.side_effect = waiting
                self.assertEqual(runtime.paint_result({"task_id": "fc-1"}), {"status": "processing"})
            get.side_effect = modal.exception.FunctionTimeoutError()
            self.assertEqual(runtime.paint_result({"task_id": "fc-1"})["status"], "failed")
            get.side_effect, get.return_value = None, {"pictures": {}, "seconds": 5}
            self.assertEqual(runtime.paint_result({"task_id": "fc-1"})["status"], "ready")
            get.return_value = {"error": "COMFY_STOPPED", "seconds": 5}
            self.assertEqual(runtime.paint_result({"task_id": "fc-1"})["status"], "failed")
        with self.assertRaises(ValueError):
            runtime.paint_result({"task_id": "../x"})


class MediaTests(unittest.TestCase):
    def test_lengths(self):
        self.assertEqual([media.usable_frames(n) for n in (90, 124, 240, 243, 400)], [90, 124, 226, 243, 243])
        self.assertTrue(all(valid_frames(media.usable_frames(n)) for n in range(90, 300)))
        with self.assertRaisesRegex(ValueError, "TOO_SHORT"):
            media.usable_frames(89)

    def test_ten_seconds_keep_their_length_and_a_silent_clip_gets_a_soundtrack(self):
        with tempfile.TemporaryDirectory() as folder:
            source = str(Path(folder) / "in.mp4")
            subprocess.run([FFMPEG, "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc=s=640x360:r=30:d=10", "-pix_fmt", "yuv420p", source], check=True)
            facts = media.prepare_clip(source, folder, (640, 360), FFMPEG)
            self.assertEqual(facts, {"frames": 243, "width": 832, "height": 480, "cuts": []})
            listing = subprocess.run([FFMPEG, "-i", str(Path(folder) / "clip.mp4")], capture_output=True).stderr
            self.assertIn(b"Audio: aac", listing)
            self.assertEqual(media.decode_image(media.frame_at(str(Path(folder) / "full.mp4"), 200)).shape, (960, 1664, 3))
            self.assertTrue((Path(folder) / "sheet.jpg").stat().st_size > 1000)
            with self.assertRaisesRegex(ValueError, "FRAME_OUT_OF_RANGE"):
                media.frame_at(str(Path(folder) / "full.mp4"), 400)

    def test_cuts_are_reported(self):
        with tempfile.TemporaryDirectory() as folder:
            source = str(Path(folder) / "in.mp4")
            subprocess.run([FFMPEG, "-y", "-v", "error", "-f", "lavfi", "-i", "color=black:s=240x416:r=24:d=2.5", "-f", "lavfi", "-i", "color=white:s=240x416:r=24:d=2.5",
                            "-filter_complex", "concat=n=2:v=1", "-pix_fmt", "yuv420p", source], check=True)
            self.assertEqual(media.prepare_clip(source, folder, (240, 416), FFMPEG)["cuts"], [60])

    def test_unreadable_files(self):
        with tempfile.TemporaryDirectory() as folder:
            bad = Path(folder) / "bad.mp4"
            bad.write_bytes(b"not a video")
            with self.assertRaisesRegex(ValueError, "SOURCE_VIDEO_UNREADABLE"):
                media.prepare_clip(str(bad), folder, (480, 832), FFMPEG)
        with self.assertRaisesRegex(ValueError, "IMAGE_UNREADABLE"):
            media.decode_image(b"nope")

    def test_a_moved_background_is_put_back_even_with_another_person(self):
        source, painted = scene(), scene(person=(200, 60, 220))
        moved = cv2.warpAffine(painted, np.float32([[1, 0, 6], [0, 1, 22]]), (480, 832), borderMode=cv2.BORDER_REFLECT)
        fixed, info = media.align(media.encode_png(source), media.encode_png(moved))
        self.assertEqual(info["state"], "adjusted")
        self.assertAlmostEqual(info["shift_px"], 22.8, delta=1)
        self.assertLess(info["left_px"], 1)
        self.assertLess(np.abs(media.decode_image(fixed)[300:, 300:].astype(int) - source[300:, 300:]).mean(), 6)
        self.assertEqual(media.align(media.encode_png(source), media.encode_png(painted))[1]["state"], "ok")

    def test_an_unknown_background_is_reported_not_refused(self):
        other = np.random.default_rng(9).integers(0, 255, (832, 480, 3), np.uint8)
        fixed, info = media.align(media.encode_png(scene()), media.encode_png(other))
        self.assertEqual(info, {"state": "unverified"})
        self.assertEqual(media.decode_image(fixed).shape, (832, 480, 3))
        zoomed = cv2.resize(scene()[83:749, 48:432], (480, 832))
        self.assertEqual(media.align(media.encode_png(scene()), media.encode_png(zoomed))[1]["state"], "off")


class Store(dict):
    def download(self, path):
        return self[path]

    def upload(self, path, data, options):
        self[path] = data


class SiteTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(runtime.site_api)
        env = patch.dict(os.environ, {"MODELJUTSU_DISPATCH_SECRET": "right"})
        env.start()
        self.addCleanup(env.stop)

    def post(self, path, body, secret="right"):
        return self.client.post(path, json=body, headers={"x-comfy-secret": secret})

    def test_the_secret_is_required_everywhere(self):
        for path in ("/", "/media/prepare", "/media/align", "/media/paint", "/media/paint_result"):
            self.assertEqual(self.post(path, {}, "wrong").status_code, 401)
        self.assertEqual(self.post("/", {"run_id": "x"}).status_code, 400)
        self.assertEqual(self.post("/media/other", {}).status_code, 404)

    def test_files_outside_the_owner_folder_are_refused(self):
        for path in ("other/remake/a.png", f"{OWNER}/remake/../../x", f"{OWNER}/else/a.png", None):
            with self.assertRaises(ValueError):
                runtime.owned(path, OWNER)

    def test_align_step_reads_and_writes_the_store(self):
        folder = f"{OWNER}/remake/p1"
        store = Store({f"{folder}/frame_3.png": media.encode_png(scene()), f"{folder}/raw.png": media.encode_png(scene(person=(9, 9, 200)))})
        result = runtime.media_step("align", {"owner": OWNER, "folder": folder, "source": f"{folder}/frame_3.png", "painted": f"{folder}/raw.png", "name": "painted_1"}, store)
        self.assertEqual((result["path"], result["alignment"]["state"]), (f"{folder}/painted_1.png", "ok"))
        self.assertIn(result["path"], store)


if __name__ == "__main__":
    unittest.main()
