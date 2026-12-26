"""Free-of-GPU proof that a large MP4 leaves an isolated Modal worker and reaches private storage unchanged.

    modal run -m modal_app.modeljutsu_delivery_probe --env comfy-admin

Same isolation, same source packaging and same delivery code as the real runtime. The probe object is deleted at the end.
Inputs are larger than 2 MB on purpose: they take the same path as a source clip and two photos.
"""
import time

import modal

from modal_app.modeljutsu_app import REGION, broker_image, database_secret, image

app = modal.App("alphogenai-modeljutsu-probe")
OUTPUT_BYTES = 20 * 1024 * 1024
INPUT_BYTES = 5 * 1024 * 1024


@app.function(image=image, cpu=1, memory=2048, timeout=120, startup_timeout=120, region=REGION,
              block_network=True, restrict_modal_access=True, single_use_containers=True, max_containers=1)
def isolated_worker(job: dict, start_before: float):
    import hashlib
    import random
    yield {"call_id": modal.current_function_call_id()}
    if time.time() >= start_before:
        raise TimeoutError("EXECUTOR_START_EXPIRED")
    from modal_app.comfy.transfer import output_frames
    if hashlib.sha256(job["files"]["source.mp4"]).hexdigest() != job["sha256"]:
        raise ValueError("INVALID_INPUT_NAME")
    import subprocess
    from modal_app.comfy.source_video import shown_size, upscale_if_small, upscaled_size
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=480x832:r=24:d=5", "/tmp/small.mp4"], check=True)
    started = time.time()
    upscale_if_small("/tmp/small.mp4", "/tmp/large.mp4", 5)
    if shown_size("/tmp/large.mp4") != upscaled_size(480, 832):
        raise ValueError("SOURCE_VIDEO_UNREADABLE")
    print("source_enlarged", shown_size("/tmp/large.mp4"), f"{time.time() - started:.1f}s", flush=True)
    raw = b"\x00\x00\x00\x18ftyp" + random.Random(22).randbytes(OUTPUT_BYTES - 8)
    yield from output_frames({"mp4": raw, "generation_seconds": 1})


@app.function(image=image, cpu=1, memory=2048, timeout=120, startup_timeout=120, region=REGION,
              block_network=True, restrict_modal_access=True, single_use_containers=True, max_containers=1)
def silent_worker(job: dict, start_before: float):
    for second in range(110):
        print("silent_worker_alive", second, flush=True)
        time.sleep(1)
    yield {"call_id": modal.current_function_call_id()}


@app.function(image=broker_image, secrets=[database_secret], timeout=300, retries=0, region=REGION)
def probe() -> dict:
    import asyncio
    import hashlib
    import os
    import random
    import uuid
    from supabase import create_client
    from modal_app.comfy.cancellable_stream import StreamError, collect_stream

    source = random.Random(1).randbytes(INPUT_BYTES)
    job = {"files": {"source.mp4": source}, "sha256": hashlib.sha256(source).hexdigest()}
    calls: list[str] = []
    result = asyncio.run(collect_stream(isolated_worker, job, calls.append, 120, 180))
    sent = b"\x00\x00\x00\x18ftyp" + random.Random(22).randbytes(OUTPUT_BYTES - 8)

    db = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    bucket, key = db.storage.from_("modeljutsu-inputs"), f"delivery-probe/{uuid.uuid4()}.mp4"
    bucket.upload(key, result["mp4"], {"content-type": "video/mp4", "cache-control": "no-store", "upsert": "false"})
    try:
        stored = bucket.download(key)
    finally:
        bucket.remove([key])

    started = time.time()
    try:
        asyncio.run(collect_stream(silent_worker, {}, calls.append, 15, 60))
        stopped = "NOT_STOPPED"
    except StreamError as error:
        stopped = error.code
    return {"call_ids": calls, "bytes": len(stored), "expected_sha256": hashlib.sha256(sent).hexdigest(),
            "stored_sha256": hashlib.sha256(stored).hexdigest(), "silent_worker": stopped,
            "silent_worker_stopped_after": round(time.time() - started)}


@app.local_entrypoint()
def main():
    result = probe.remote()
    print(result)
    assert result["bytes"] == OUTPUT_BYTES and result["stored_sha256"] == result["expected_sha256"], "DELIVERY FAILED"
    assert result["silent_worker"] == "GPU_START_TIMEOUT", "SILENT WORKER NOT STOPPED"
    print("PASS")
