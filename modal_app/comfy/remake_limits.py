"""Clip lengths Viggle Remake accepts, shared by the GPU image (no OpenCV there) and the media steps."""
FPS = 24
MIN_FRAMES, MAX_FRAMES = 90, 243  # 17n + 5: 3.8 s to 10.1 s


def valid_frames(count: int) -> bool:
    return MIN_FRAMES <= count <= MAX_FRAMES and (count - 5) % 17 == 0
