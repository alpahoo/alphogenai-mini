"""Source clip enlargement: local ffmpeg only."""
import subprocess
import tempfile
import unittest
from pathlib import Path

import av
import imageio_ffmpeg

from modal_app.comfy.source_video import shown_size, upscale_if_small, upscaled_size

FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


class SourceVideoTests(unittest.TestCase):
    def test_sizes(self):
        for source in ((480, 832), (832, 480), (360, 640), (640, 640), (320, 240)):
            with self.subTest(source=source):
                w, h = upscaled_size(*source)
                self.assertEqual((w % 32, h % 32), (0, 0))
                self.assertTrue(800_000 <= w * h <= 1_000_000)
                self.assertAlmostEqual(w / h / (source[0] / source[1]), 1, delta=0.02)

    def test_large_clips_are_left_alone(self):
        for source in ((704, 1216), (720, 1280), (1080, 1920), (3840, 2160)):
            self.assertIsNone(upscaled_size(*source))

    def make(self, folder, size, *extra):
        path = str(Path(folder) / "in.mp4")
        subprocess.run([FFMPEG, "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc2=s={size}:r=24:d=3", "-f", "lavfi",
                        "-i", "sine=d=3", "-pix_fmt", "yuv420p", *extra, path], check=True)
        return path

    def test_small_clip_keeps_timing_and_sound(self):
        with tempfile.TemporaryDirectory() as folder:
            source, target = self.make(folder, "240x416"), str(Path(folder) / "out.mp4")
            size = upscale_if_small(source, target, 5, FFMPEG)
            self.assertEqual(shown_size(target, FFMPEG), size)
            with av.open(target) as clip:
                self.assertEqual(sum(1 for _ in clip.decode(video=0)), 72)
                self.assertEqual(len(clip.streams.audio), 1)

    def test_silent_clip_is_trimmed(self):
        with tempfile.TemporaryDirectory() as folder:
            source, target = self.make(folder, "240x416", "-an"), str(Path(folder) / "out.mp4")
            upscale_if_small(source, target, 1, FFMPEG)
            with av.open(target) as clip:
                self.assertEqual(sum(1 for _ in clip.decode(video=0)), 48)
                self.assertEqual(len(clip.streams.audio), 0)

    def test_unreadable_file(self):
        with tempfile.TemporaryDirectory() as folder:
            bad = Path(folder) / "bad.mp4"
            bad.write_bytes(b"not a video")
            with self.assertRaisesRegex(ValueError, "SOURCE_VIDEO_UNREADABLE"):
                upscale_if_small(str(bad), str(Path(folder) / "out.mp4"), 5, FFMPEG)


if __name__ == "__main__":
    unittest.main()
