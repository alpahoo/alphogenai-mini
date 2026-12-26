"""Private Model Jutsu runtime for AlphoGenAI.

This module is intentionally separate from ``modal_app.comfy.app``. It uses
ComfyUI v0.50 and the Model Jutsu custom nodes; the existing H3 runtime uses a
different ComfyUI version and must not be changed by this experiment.

Manual deployment only, always as a module so the shared transfer code is packaged:
    modal deploy -m modal_app.modeljutsu_app --env comfy-admin
The model volume is mounted read-only during swaps.
"""
from __future__ import annotations

import os
import time
from datetime import datetime, timezone
from pathlib import Path

import modal
from fastapi import FastAPI, HTTPException, Request

REGION = os.environ.get("H3_MODAL_REGION")
if not REGION:
    raise RuntimeError("Set H3_MODAL_REGION before loading the Model Jutsu app")

COMFY_VERSION = "v0.50.0"
COMFY_DIR = "/root/ComfyUI"
MODELS_DIR = "/models"
COMFY_URL = "http://127.0.0.1:8188"
MODELJUTSU_MAX_SECONDS = 10
# All below the SQL 30-minute deadline. A 5 s clip takes about 300 s once the GPU has started. A longer
# clip is one single take of up to 10 s, or pieces of up to 5.2 s when it has cuts, and gets a longer limit.
MODELJUTSU_START_WINDOW_SECONDS = 180
MODELJUTSU_EXECUTOR_TIMEOUT_SECONDS = 1200
MODELJUTSU_TRANSFER_MARGIN_SECONDS = 75
MODELJUTSU_BROKER_TIMEOUT_SECONDS = 1560


def execution_limit(seconds: int) -> int:
    return 540 if seconds <= 5 else MODELJUTSU_EXECUTOR_TIMEOUT_SECONDS


def collect_limit(seconds: int) -> int:
    return MODELJUTSU_START_WINDOW_SECONDS + execution_limit(seconds) + 20


def min_remaining(seconds: int) -> int:
    """Less than this left before the deadline: refuse before any GPU is requested."""
    return execution_limit(seconds) + 120


CPU = 8
MEMORY_GIB = 64

app = modal.App("alphogenai-modeljutsu")
volume = modal.Volume.from_name(os.environ.get("MODELJUTSU_MODELS_VOLUME", "alphogenai-comfy-models"), create_if_missing=False)
custom_nodes = Path(__file__).parent / "modeljutsu" / "ComfyUI-ModelJutsu"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "fonts-dejavu-core")
    .run_commands(
        f"git clone --depth 1 --branch {COMFY_VERSION} https://github.com/comfyanonymous/ComfyUI {COMFY_DIR}",
        f"pip install -r {COMFY_DIR}/requirements.txt",
        f"mkdir -p {COMFY_DIR}/custom_nodes/ComfyUI-ModelJutsu",
    )
    .pip_install("requests==2.32.5", "faster-whisper", "fastapi==0.121.1")
    .env({"HF_HOME": f"{MODELS_DIR}/hf_home", "H3_MODAL_REGION": REGION, "MODELJUTSU_RUNTIME_REGION": REGION})
    .add_local_python_source("modal_app.comfy")
    .add_local_dir(custom_nodes, f"{COMFY_DIR}/custom_nodes/ComfyUI-ModelJutsu", ignore=["**/__pycache__/**"])
)
broker_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("supabase==2.28.0", "modal==1.6.3", "fastapi==0.121.1")
    .env({"H3_MODAL_REGION": REGION, "MODELJUTSU_RUNTIME_REGION": REGION})
    .add_local_python_source("modal_app.comfy")
)
# Dispatch authentication has its own secret; H3 and MOSS keep theirs.
dispatch_secret = modal.Secret.from_name("alphagenai-modeljutsu-dispatch")
database_secret = modal.Secret.from_name("alphogenai-comfy-broker")


def build_workflow(video: str, photos: list[str], sentence: str, size: int, seconds: int, seed: int,
                   prompt_maker: bool, redraw_every_shot: bool, single_take: bool = True) -> dict:
    """Big face and Small Faces stay off: both need a face model that is not licensed for commercial use."""
    if not 1 <= seconds <= MODELJUTSU_MAX_SECONDS:
        raise ValueError("MODELJUTSU_SECONDS_OUT_OF_RANGE")
    if not 1 <= len(photos) <= 2:
        raise ValueError("MODELJUTSU_REFERENCE_COUNT_OUT_OF_RANGE")
    if size not in (480, 768):
        raise ValueError("MODELJUTSU_SIZE_NOT_SUPPORTED")
    workflow = {
        "1": {"class_type": "LoadVideo", "inputs": {"file": video}},
        "5": {"class_type": "ModelJutsuCharacters", "inputs": {
            **{f"big_face_{i}": False for i in range(1, 5)},
        }},
        "6": {"class_type": "ModelJutsuPlan", "inputs": {
            "video": ["1", 0], "characters": ["5", 0], "writer": ["7", 0],
            "prompt_maker": prompt_maker, "text": sentence, "size": str(size), "seconds": seconds,
        }},
        "7": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3.8_27b_wxa8_gptq.safetensors", "type": "stable_diffusion", "device": "default"}},
        "8": {"class_type": "UNETLoader", "inputs": {"unet_name": "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "weight_dtype": "default"}},
        "9": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["8", 0], "strength_model": 1.0, "lora_name": "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors"}},
        "10": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["9", 0], "strength_model": 1.0, "lora_name": "h3_character_swap_v1.5.safetensors"}},
        "11": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "type": "minimax", "device": "default"}},
        "12": {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_h3_video_vae_fp16.safetensors"}},
        "13": {"class_type": "VAELoader", "inputs": {"vae_name": "minimax_h3_audio_vae_fp32.safetensors"}},
        "14": {"class_type": "ModelJutsuSwap", "inputs": {
            "plan": ["6", 0], "model": ["10", 0], "clip": ["11", 0], "vae": ["12", 0],
            "audio_vae": ["13", 0], "steps": 8, "seed": seed, "redraw_every_shot": redraw_every_shot,
            "single_take": single_take,
        }},
        "16": {"class_type": "SaveVideo", "inputs": {"video": ["14", 0], "filename_prefix": "modeljutsu/swap", "format": "auto", "format.codec": "auto"}},
    }
    for index, name in enumerate(photos, 1):
        node_id = str(20 + index)
        slot = "character 1" if index == 1 else f"character 1 - image {index}"
        workflow[node_id] = {"class_type": "LoadImage", "inputs": {"image": name}}
        workflow["5"]["inputs"][f"character_1.{slot}"] = [node_id, 0]
    return workflow


def log_prompt(folder: Path) -> None:
    """The text H3 was given, in the private Modal log: without it a wrong gesture cannot be explained. Never fails a render."""
    try:
        for path in sorted(folder.glob("prompt_*.txt")):
            print(f"modeljutsu_prompt_begin\n{path.read_text(encoding='utf-8')}\nmodeljutsu_prompt_end", flush=True)
    except Exception as error:
        print(f"modeljutsu_prompt_unreadable {type(error).__name__}", flush=True)


@app.function(
    image=image, gpu="H100", cpu=CPU, memory=MEMORY_GIB * 1024,
    volumes={MODELS_DIR: volume.with_mount_options(read_only=True)},
    timeout=MODELJUTSU_EXECUTOR_TIMEOUT_SECONDS, max_containers=1, startup_timeout=120, region=REGION,
    block_network=True, restrict_modal_access=True, single_use_containers=True,
)
def swap(job: dict, start_before: float):
    """job: files, video, photos, sentence, size, seconds, seed, prompt_maker, redraw_every_shot, single_take."""
    import subprocess
    import requests

    t0 = time.time()
    # Publish the cancellation handle before model loading or generation starts.
    yield {"call_id": modal.current_function_call_id()}
    if time.time() >= start_before:
        raise TimeoutError("EXECUTOR_START_EXPIRED")
    from modal_app.comfy.transfer import output_frames  # Before any GPU work: a packaging error must not cost a render.
    input_dir = Path(COMFY_DIR) / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    for name, data in job["files"].items():
        if "/" in name or "\\" in name or name in ("", ".", ".."):
            raise ValueError("INVALID_INPUT_NAME")
        input_path = input_dir / name
        input_path.write_bytes(data)
    if job["size"] == 768:  # Before ComfyUI starts: an unreadable clip must not cost a model load.
        from modal_app.comfy.source_video import upscale_if_small
        enlarged = upscale_if_small(str(input_dir / job["video"]), str(input_dir / "source_enlarged.mp4"), job["seconds"])
        if enlarged:
            print(f"source_enlarged {enlarged[0]}x{enlarged[1]}")
            job["video"] = "source_enlarged.mp4"
    config = Path("/root/modeljutsu_paths.yaml")
    config.write_text("lab:\n  base_path: /models\n  diffusion_models: diffusion_models\n  text_encoders: text_encoders\n  vae: vae\n  loras: loras\n  background_removal: background_removal\n", encoding="utf-8")
    proc = subprocess.Popen(["python", "main.py", "--listen", "127.0.0.1", "--port", "8188", "--disable-auto-launch", "--extra-model-paths-config", str(config)], cwd=COMFY_DIR)
    try:
        for _ in range(240):
            if proc.poll() is not None:
                raise RuntimeError("COMFY_START_FAILED")
            try:
                if requests.get(f"{COMFY_URL}/system_stats", timeout=2).ok:
                    break
            except requests.RequestException:
                time.sleep(1)
        else:
            raise RuntimeError("COMFY_START_TIMEOUT")
        workflow = build_workflow(job["video"], job["photos"], job["sentence"], job["size"], job["seconds"], job["seed"],
                                  job["prompt_maker"], job["redraw_every_shot"], job.get("single_take", True))
        response = requests.post(f"{COMFY_URL}/prompt", json={"prompt": workflow}, timeout=30)
        response.raise_for_status()
        prompt_id = response.json()["prompt_id"]
        while True:
            if time.time() - t0 > execution_limit(job["seconds"]) - 25:
                raise TimeoutError("GPU_EXECUTION_TIMEOUT")
            if proc.poll() is not None:
                raise RuntimeError("COMFY_STOPPED")
            history = requests.get(f"{COMFY_URL}/history/{prompt_id}", timeout=60).json().get(prompt_id)
            if history:
                break
            time.sleep(3)
        if history["status"]["status_str"] == "error":
            raise RuntimeError("COMFY_GENERATION_FAILED")
        item = next(x for value in history["outputs"]["16"].values() for x in value if isinstance(x, dict) and "filename" in x)
        output = requests.get(f"{COMFY_URL}/view", params={key: item[key] for key in ("filename", "subfolder", "type")}, timeout=120)
        output.raise_for_status()
        yield from output_frames({"mp4": output.content, "generation_seconds": round(time.time() - t0)})
    finally:
        proc.terminate()
        log_prompt(Path(COMFY_DIR) / "output" / "modeljutsu")


ERROR_MARKERS = (
    "EXECUTION_DEADLINE_TOO_CLOSE", "EXECUTION_DEADLINE_MISSING", "EXECUTOR_START_EXPIRED", "GPU_EXECUTION_TIMEOUT",
    "COMFY_START_FAILED", "COMFY_START_TIMEOUT", "COMFY_STOPPED", "COMFY_GENERATION_FAILED",
    "INVALID_EXECUTOR_HANDLE", "INVALID_INPUT_NAME", "INVALID_OUTPUT", "INCOMPLETE_OUTPUT", "INVALID_DURATION",
    "MODELJUTSU_SECONDS_OUT_OF_RANGE", "MODELJUTSU_REFERENCE_COUNT_OUT_OF_RANGE", "MODELJUTSU_SIZE_NOT_SUPPORTED",
    "MISSING_OUTPUTS", "SOURCE_VIDEO_UNREADABLE",
)


def error_code(error: Exception) -> str:
    """Fixed, non-sensitive code for the run record; the message itself is never stored."""
    code = getattr(error, "code", None)
    if type(error).__name__ == "StreamError" and isinstance(code, str):
        return code
    text = str(error)
    for marker in ERROR_MARKERS:
        if marker in text:
            return marker
    if type(error).__name__ == "AuthError" or "BlobCreate" in text:
        return "MODAL_AUTH_ERROR"
    return type(error).__name__.upper()[:80]


@app.function(image=broker_image, secrets=[dispatch_secret, database_secret], timeout=MODELJUTSU_BROKER_TIMEOUT_SECONDS, retries=0, max_containers=1, region=REGION)
def broker(run_id: str):
    """Private DB-backed adapter used by the SaaS dispatcher."""
    import asyncio
    import json
    from supabase import create_client
    from modal_app.comfy.cancellable_stream import collect_stream

    def deadline_seconds(row: dict) -> float:
        value = row.get("execution_deadline")
        if not value:
            raise RuntimeError("EXECUTION_DEADLINE_MISSING")
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp() - time.time()

    db = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    if db.rpc("claim_comfy_admin_run", {"p_run": run_id}).execute().data is not True:
        return
    uploaded: list[str] = []
    finished = False
    try:
        row = db.table("comfy_runs").select("*").eq("id", run_id).single().execute().data
        params = row["params_effective"]
        remaining = deadline_seconds(row)
        if remaining < min_remaining(int(params["seconds"])):
            raise TimeoutError("EXECUTION_DEADLINE_TOO_CLOSE")
        characters = json.loads(params["character_images_json"])
        files: dict[str, bytes] = {}
        video_name = "source.mp4"
        files[video_name] = db.storage.from_("modeljutsu-inputs").download(params["source_video_path"])
        photos: list[str] = []
        for character in characters:
            for index, path in enumerate(character["paths"], 1):
                name = f"character_{character['id']}_{index}.png"
                files[name] = db.storage.from_("modeljutsu-inputs").download(path)
                photos.append(name)
        job = {"files": files, "video": video_name, "photos": photos, "sentence": params["prompt"],
               "size": int(params["size"]), "seconds": int(params["seconds"]), "seed": int(params["seed"]),
               "prompt_maker": params["prompt_maker"] == "true", "redraw_every_shot": params["redraw_every_shot"] == "true",
               "single_take": params.get("single_take", "true") == "true"}

        def save_call_id(call_id: str):
            db.table("comfy_runs").update({"modal_call_id": call_id}).eq("id", run_id).execute()

        budget = min(collect_limit(job["seconds"]), deadline_seconds(row) - MODELJUTSU_TRANSFER_MARGIN_SECONDS)
        result = asyncio.run(collect_stream(swap, job, save_call_id, MODELJUTSU_START_WINDOW_SECONDS, budget))
        raw = result.get("mp4")
        if not isinstance(raw, bytes) or len(raw) > 100 * 1024 * 1024 or raw[4:8] != b"ftyp":
            raise ValueError("INVALID_OUTPUT")
        for role in ("raw", "final"):
            key = f"{row['user_id']}/{run_id}/{role}.mp4"
            db.storage.from_("comfy-outputs").upload(key, raw, {"content-type": "video/mp4", "cache-control": "no-store", "upsert": "false"})
            uploaded.append(key)
            db.table("comfy_assets").insert({"run_id": run_id, "owner_id": row["user_id"], "role": role, "storage_key": key}).execute()
        finished = db.rpc("finish_comfy_admin_run", {"p_run": run_id, "p_success": True, "p_error": None, "p_seconds": result.get("generation_seconds")}).execute().data is True
    except Exception as error:
        code = error_code(error)
        print(f"modeljutsu_run_failed run={run_id} code={code}")
        db.rpc("finish_comfy_admin_run", {"p_run": run_id, "p_success": False, "p_error": code, "p_seconds": None}).execute()
    finally:
        if not finished:
            if uploaded: db.storage.from_("comfy-outputs").remove(uploaded)
            db.table("comfy_assets").delete().eq("run_id", run_id).execute()


dispatch_api = FastAPI()

@dispatch_api.post("/")
async def dispatch_http(request: Request):
    import secrets
    import uuid
    expected = os.environ.get("MODELJUTSU_DISPATCH_SECRET", "")
    if not expected or not secrets.compare_digest(request.headers.get("x-comfy-secret", ""), expected):
        raise HTTPException(401, "Unauthorized")
    try: body = await request.json()
    except Exception: raise HTTPException(400, "Invalid run")
    try: run_id = str(uuid.UUID(body["run_id"]))
    except (KeyError, ValueError, TypeError): raise HTTPException(400, "Invalid run")
    broker.spawn(run_id)
    return {"accepted": True}

@app.function(image=broker_image, secrets=[dispatch_secret], timeout=30, region=REGION)
@modal.asgi_app(label="alphagenai-modeljutsu-dispatch")
def dispatch():
    return dispatch_api
