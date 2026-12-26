"""Bring a small source clip up to H3's working size.

The nodes only scale down: a 480x832 clip rendered at "768" stays 480x832 and the new face lacks detail.
"""
from __future__ import annotations

import math
import subprocess

PIXEL_BUDGET = 1_000_000  # The nodes' own budget for size "768".
MIN_FILL = 0.8


def upscaled_size(width: int, height: int) -> tuple[int, int] | None:
    """Closest shape in steps of 32 within the budget, or None when the clip is already large enough."""
    if width * height >= MIN_FILL * PIXEL_BUDGET:
        return None
    ratio = width / height
    sizes = [(w, h) for w in range(256, 4096, 32) for h in range(256, 4096, 32)
             if MIN_FILL * PIXEL_BUDGET <= w * h <= PIXEL_BUDGET]
    return min(sizes, key=lambda s: (round(abs(math.log(s[0] / s[1] / ratio)), 3), -s[0] * s[1]))


def _run(command: list[str]) -> bytes:
    try:
        done = subprocess.run(command, capture_output=True, timeout=90)
    except subprocess.TimeoutExpired:
        raise ValueError("SOURCE_VIDEO_UNREADABLE") from None
    if done.returncode:
        raise ValueError("SOURCE_VIDEO_UNREADABLE")
    return done.stdout


def shown_size(path: str, ffmpeg: str = "ffmpeg") -> tuple[int, int]:
    """Size as a player shows it, after rotation and pixel shape."""
    head = _run([ffmpeg, "-v", "error", "-nostdin", "-i", path, "-map", "0:v:0", "-frames:v", "1",
                 "-vf", "scale=iw*sar:ih,setsar=1", "-f", "image2pipe", "-c:v", "ppm", "-"])[:64].split()
    if len(head) < 3 or head[0] != b"P6":
        raise ValueError("SOURCE_VIDEO_UNREADABLE")
    return int(head[1]), int(head[2])


def upscale_if_small(source: str, target: str, seconds: int, ffmpeg: str = "ffmpeg") -> tuple[int, int] | None:
    """Write an enlarged copy to ``target`` and return its size; None means ``source`` is used as is."""
    size = upscaled_size(*shown_size(source, ffmpeg))
    if size is None:
        return None
    w, h = size
    _run([ffmpeg, "-y", "-v", "error", "-nostdin", "-i", source, "-map", "0:v:0", "-map", "0:a:0?", "-t", str(seconds + 1),
          "-vf", f"scale=iw*sar:ih,setsar=1,scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,crop={w}:{h}",
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", target])
    return size
