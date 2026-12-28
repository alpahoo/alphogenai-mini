"""Free (CPU only) media steps around Viggle Remake: bring a clip to the engine's canvas, extract frames, and put a
repainted frame back on the background of the frame it was painted from.
"""
from __future__ import annotations

import subprocess
from pathlib import Path

from modal_app.comfy.remake_limits import FPS, MAX_FRAMES, MIN_FRAMES

SHEET_FRAMES = 12
PAD_FRAMES = 4  # The last frame may be held 0.17 s: a 10 s or 5 s clip then keeps its whole length.


def canvas(width: int, height: int) -> tuple[int, int]:
    return (832, 480) if width > height else (480, 832)


def usable_frames(count: int) -> int:
    """Longest length the engine accepts within the clip."""
    if count < MIN_FRAMES:
        raise ValueError("SOURCE_VIDEO_TOO_SHORT")
    count = min(count, MAX_FRAMES)
    return count - (count - 5) % 17


def _run(command: list[str], timeout: int = 100) -> bytes:
    try:
        done = subprocess.run(command, capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise ValueError("SOURCE_VIDEO_UNREADABLE") from None
    if done.returncode:
        raise ValueError("SOURCE_VIDEO_UNREADABLE")
    return done.stdout


def _count(path: str) -> int:
    import cv2

    clip, n = cv2.VideoCapture(path), 0
    while clip.grab():
        n += 1
    return n


def prepare_clip(source: str, folder: str, shown_size: tuple[int, int], ffmpeg: str = "ffmpeg") -> dict:
    """Write full.mp4 (twice the canvas, for painting), clip.mp4 (what the engine reads) and sheet.jpg."""
    import cv2
    import numpy as np

    w, h = canvas(*shown_size)
    full, clip = str(Path(folder) / "full.mp4"), str(Path(folder) / "clip.mp4")
    _run([ffmpeg, "-y", "-v", "error", "-nostdin", "-i", source, "-map", "0:v:0", "-frames:v", str(MAX_FRAMES),
          "-vf", f"scale=iw*sar:ih,setsar=1,fps={FPS},tpad=stop_mode=clone:stop={PAD_FRAMES},scale={w * 2}:{h * 2}:force_original_aspect_ratio=increase:flags=lanczos,crop={w * 2}:{h * 2}",
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p", full])
    frames = usable_frames(_count(full))
    seconds = f"{frames / FPS:.4f}"
    # The engine reads the soundtrack of the clip: a silent one is added when the source has none.
    silence = ["-f", "lavfi", "-t", seconds, "-i", "anullsrc=r=48000:cl=stereo"]
    for sound, track in ((["-i", source], "1:a:0"), (silence, "1:a:0")):
        try:
            _run([ffmpeg, "-y", "-v", "error", "-nostdin", "-i", full, *sound, "-map", "0:v:0", "-map", track,
                  "-vf", f"scale={w}:{h}:flags=lanczos", "-frames:v", str(frames), "-t", seconds,
                  "-c:v", "libx264", "-preset", "veryfast", "-crf", "12", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
                  "-movflags", "+faststart", clip])
            break
        except ValueError:
            if sound is silence:
                raise
    if _count(clip) != frames:
        raise ValueError("SOURCE_VIDEO_UNREADABLE")

    wanted = [round(i * (frames - 1) / (SHEET_FRAMES - 1)) for i in range(SHEET_FRAMES)]
    reader, tiles, cuts, previous = cv2.VideoCapture(clip), [], [], None
    for index in range(frames):
        ok, picture = reader.read()
        if not ok:
            raise ValueError("SOURCE_VIDEO_UNREADABLE")
        small = cv2.resize(picture, (64, 64), interpolation=cv2.INTER_AREA).astype(np.int16)
        if previous is not None and np.abs(small - previous).mean() > 40:
            cuts.append(index)
        previous = small
        if index in wanted:
            tile = cv2.resize(picture, (w // 2, h // 2), interpolation=cv2.INTER_AREA)
            cv2.rectangle(tile, (0, 0), (118, 24), (0, 0, 0), -1)
            cv2.putText(tile, f"frame {index}", (6, 17), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1, cv2.LINE_AA)
            tiles.append(tile)
    columns = 4 if w > h else 6
    sheet = np.vstack([np.hstack(tiles[i:i + columns]) for i in range(0, SHEET_FRAMES, columns)])
    cv2.imwrite(str(Path(folder) / "sheet.jpg"), sheet, [cv2.IMWRITE_JPEG_QUALITY, 88])
    return {"frames": frames, "width": w, "height": h, "cuts": cuts}


def decode_image(raw: bytes):
    import cv2
    import numpy as np

    picture = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
    if picture is None:
        raise ValueError("IMAGE_UNREADABLE")
    return picture


def encode_png(picture) -> bytes:
    import cv2

    return cv2.imencode(".png", picture)[1].tobytes()


def reference_photo(raw: bytes) -> bytes:
    """About 1 megapixel at most, as in the validated trials."""
    import cv2

    picture = decode_image(raw)
    h, w = picture.shape[:2]
    if not 0.4 <= w / h <= 2.5 or min(w, h) < 256:
        raise ValueError("PHOTO_SIZE_NOT_SUPPORTED")
    scale = min(1, (1024 * 1024 / (w * h)) ** 0.5)
    size = (max(256, round(w * scale)), max(256, round(h * scale)))
    return encode_png(cv2.resize(picture, size, interpolation=cv2.INTER_AREA))


def frame_at(full_clip: str, index: int) -> bytes:
    import cv2

    reader = cv2.VideoCapture(full_clip)
    for _ in range(index):
        if not reader.grab():
            raise ValueError("FRAME_OUT_OF_RANGE")
    ok, picture = reader.read()
    if not ok:
        raise ValueError("FRAME_OUT_OF_RANGE")
    return encode_png(picture)


def _drift(source, picture):
    """Similarity transform of the background from ``source`` to ``picture``, or None when it is not recognised.

    The whole frame is searched: the person changes, so their points do not agree and are left out by RANSAC.
    """
    import cv2
    import numpy as np

    h, w = source.shape[:2]
    sift = cv2.SIFT_create(5000)
    ka, da = sift.detectAndCompute(cv2.cvtColor(source, cv2.COLOR_BGR2GRAY), None)
    kb, db = sift.detectAndCompute(cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY), None)
    if da is None or db is None or len(kb) < 2:
        return None
    pairs = [m for m in cv2.BFMatcher().knnMatch(da, db, k=2) if len(m) == 2]
    good = [a for a, b in pairs if a.distance < 0.75 * b.distance]
    if len(good) < 40:
        return None
    start = np.float32([ka[g.queryIdx].pt for g in good])
    matrix, inliers = cv2.estimateAffinePartial2D(start, np.float32([kb[g.trainIdx].pt for g in good]), ransacReprojThreshold=4)
    if matrix is None or inliers.sum() < 30 or inliers.mean() < 0.25:
        return None
    centre = start[inliers.ravel() == 1].mean(0)
    zoom = float(np.hypot(matrix[0, 0], matrix[1, 0]))
    return matrix, zoom, float(np.hypot(*(matrix @ np.append(centre, 1) - centre)))


def align(source_png: bytes, painted: bytes) -> tuple[bytes, dict]:
    """Never refuses a picture: the administrator sees the state and decides.

    state: "ok" (already in place), "adjusted" (moved back), "unverified" (background not recognised),
    "off" (framing too different to be corrected).
    """
    import cv2
    import numpy as np

    source, picture = decode_image(source_png), decode_image(painted)
    h, w = source.shape[:2]
    stretched = abs(picture.shape[1] / picture.shape[0] - w / h) > 0.03
    if stretched:  # Another shape: keep the proportions, crop the excess.
        scale = max(w / picture.shape[1], h / picture.shape[0])
        picture = cv2.resize(picture, (max(w, round(picture.shape[1] * scale)), max(h, round(picture.shape[0] * scale))), interpolation=cv2.INTER_LANCZOS4)
        top, left = (picture.shape[0] - h) // 2, (picture.shape[1] - w) // 2
        picture = picture[top:top + h, left:left + w]
    else:
        picture = cv2.resize(picture, (w, h), interpolation=cv2.INTER_LANCZOS4)
    found = _drift(source, picture)
    if found is None:
        return encode_png(picture), {"state": "unverified"}
    matrix, zoom, shift = found
    info = {"shift_px": round(shift, 1), "zoom": round(zoom, 4)}
    if abs(zoom - 1) > 0.08 or shift > 0.08 * h:
        return encode_png(picture), {"state": "off", **info}
    if shift < 2 and abs(zoom - 1) < 0.003:
        return encode_png(picture), {"state": "ok", **info}
    moved = cv2.warpAffine(picture, matrix, (w, h), flags=cv2.INTER_LANCZOS4 | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REFLECT)
    seen = cv2.warpAffine(np.full((h, w), 255, np.uint8), matrix, (w, h), flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP)
    top = int(np.argmax(seen[:, w // 2] > 0))
    if top:  # Missing band at the top: the source's own, blended over 50 px.
        weight = np.clip((np.arange(h) - top - 2) / 50, 0, 1)[:, None, None]
        moved = (moved * weight + source * (1 - weight)).round().astype(np.uint8)
    after = _drift(source, moved)
    if after is None or after[2] > max(2, shift):
        return encode_png(picture), {"state": "unverified", **info}
    return encode_png(moved), {"state": "adjusted", **info, "left_px": round(after[2], 1)}


