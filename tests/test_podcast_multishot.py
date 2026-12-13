"""
Assembly of a multi-shot podcast: the ffmpeg command, and the rules around it.

Run: python -m pytest tests/test_podcast_multishot.py -v
"""
from __future__ import annotations

import os
import sys
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import modal_app.video_pipeline as vp  # noqa: E402

assemble = vp.assemble_podcast_multishot.get_raw_f()


class FakeSupabase:
    def __init__(self, run, blocks):
        self.run, self.blocks, self.updates = run, blocks, []

    def table(self, name):
        query = MagicMock()
        for method in ("select", "eq", "order", "single"):
            getattr(query, method).return_value = query
        query.execute.return_value.data = self.run if name.endswith("runs") else self.blocks
        query.update.side_effect = lambda payload: (self.updates.append((name, payload)), query)[1]
        return query


RUN = {"id": "r1", "status": "assembling", "aspect_ratio": "16:9"}
READY = [{"block_index": i, "status": "ready", "video_url": f"https://r2.test/{i}.mp4"} for i in range(2)]


class TestAssemble(unittest.TestCase):
    def go(self, run, blocks, returncode=0):
        sb = FakeSupabase(run, blocks)

        def ffmpeg(cmd, **_):
            with open(cmd[-1], "wb") as fh:
                fh.write(b"mp4")
            return MagicMock(returncode=returncode, stderr=b"boom")

        with patch.object(vp, "get_supabase_client", return_value=sb), \
                patch.object(vp, "upload_to_r2", return_value="https://r2.test/final.mp4") as up, \
                patch("httpx.Client") as http, patch("subprocess.run", side_effect=ffmpeg) as ff:
            http.return_value.__enter__.return_value.get.return_value.content = b"x"
            url = assemble("r1")
        return sb, url, up, ff

    def test_success_writes_the_run_and_never_the_podcast(self):
        sb, url, _, ff = self.go(RUN, READY)
        self.assertEqual(url, "https://r2.test/final.mp4")
        self.assertEqual([n for n, _ in sb.updates], ["podcast_multishot_runs"])
        self.assertEqual(sb.updates[0][1]["status"], "done")
        self.assertEqual(ff.call_count, 1)

    def test_skips_a_run_that_is_not_assembling(self):
        sb, url, _, ff = self.go({**RUN, "status": "cancelled"}, READY)
        self.assertEqual((url, sb.updates, ff.call_count), ("", [], 0))

    def test_failures_are_recorded(self):
        for blocks, code in (([], 0), ([{**READY[0], "status": "failed"}], 0), (READY, 1)):
            sb, url, up, _ = self.go(RUN, blocks, code)
            self.assertEqual(url, "")
            self.assertEqual(sb.updates[-1][1]["status"], "failed")
            up.assert_not_called()


class TestCommand(unittest.TestCase):
    def test_joins_every_block_in_order_at_the_target_size(self):
        cmd = vp._multishot_ffmpeg_cmd(["a.mp4", "b.mp4"], 720, 1280, "out.mp4")
        graph = cmd[cmd.index("-filter_complex") + 1]
        self.assertEqual([cmd[i + 1] for i, c in enumerate(cmd) if c == "-i"], ["a.mp4", "b.mp4"])
        self.assertEqual(graph.count("scale=720:1280"), 2)
        self.assertIn("[v0][a0][v1][a1]concat=n=2:v=1:a=1", graph)
        self.assertEqual(cmd[-1], "out.mp4")


if __name__ == "__main__":
    unittest.main()
