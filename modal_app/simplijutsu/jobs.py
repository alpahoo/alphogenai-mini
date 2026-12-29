"""What a render may ask for, checked before any GPU. The same limits as SimpliJutsu's own page."""
import math
import re

H3_SIZES = ("480p", "544p", "608p", "672p", "768p", "928p", "1088p")
# mode: (longest clip in seconds, pictures, sizes)
MODES = {"people": (30, 2, H3_SIZES), "things": (30, 2, H3_SIZES), "restyle": (10, 1, ("512p", "704p")), "motion": (30, 1, H3_SIZES)}
MIN_SECONDS = 4
MAX_SENTENCE = 3000
FILE_NAME = re.compile(r"[a-z0-9_]{1,40}\.(mp4|mov|webm|mkv|m4v|png|jpg|jpeg|webp)")


def check_job(job: dict) -> dict:
    """The job itself, or ValueError with a fixed code."""
    if job["mode"] not in MODES:
        raise ValueError("MODE_NOT_SUPPORTED")
    longest, slots, sizes = MODES[job["mode"]]
    clip = job["clip"]
    for number in (clip["start"], clip["seconds"]):
        if isinstance(number, bool) or not isinstance(number, (int, float)) or not math.isfinite(number):
            raise ValueError("CLIP_WINDOW_OUT_OF_RANGE")
    if clip["start"] < 0:
        raise ValueError("CLIP_WINDOW_OUT_OF_RANGE")
    if not MIN_SECONDS <= clip["seconds"] <= longest:
        raise ValueError("SECONDS_OUT_OF_RANGE")
    if not 1 <= len(job["pictures"]) <= slots:
        raise ValueError("PICTURE_COUNT_OUT_OF_RANGE")
    if job["size"] not in sizes:
        raise ValueError("SIZE_NOT_SUPPORTED")
    if not isinstance(job["sentence"], str) or not job["sentence"].strip() or len(job["sentence"]) > MAX_SENTENCE:
        raise ValueError("SENTENCE_OUT_OF_RANGE")
    if type(job["seed"]) is not int or not 0 <= job["seed"] < 2**31:
        raise ValueError("INVALID_SEED")
    if type(job["removeBackground"]) is not bool or type(job["greenScreen"]) is not bool:
        raise ValueError("INVALID_SWITCH")
    if any(not FILE_NAME.fullmatch(name) for name in (clip["file"], *job["pictures"])):
        raise ValueError("INVALID_INPUT_NAME")
    return job


def time_limit(job: dict) -> int:
    """Seconds after which a stuck render is stopped. Wide on purpose: 5 s took 160 s at 768p and 385 s at 1088p
    (29 Dec 2026, start-up included); nothing longer has been measured yet."""
    per_second = 130 if job["size"] in ("928p", "1088p") else 60
    return 300 + math.ceil(per_second * job["clip"]["seconds"])


LONGEST_RENDER_SECONDS = 300 + 130 * 30
