"""Private Model Jutsu runtime for AlphoGenAI.

This module is intentionally separate from ``modal_app.comfy.app``. It uses
ComfyUI v0.50 and the Model Jutsu custom nodes; the existing H3 runtime uses a
different ComfyUI version and must not be changed by this experiment.

Manual deployment only. The model volume is mounted read-only during swaps.
"""
from __future__ import annotations

import os
import time
from pathlib import Path

import modal
from fastapi import Request

REGION = os.environ.get("H3_MODAL_REGION")
# Model Jutsu uses a dedicated Modal secret for dispatch authentication.
if not REGION:
    raise RuntimeError("Set H3_MODAL_REGION before loading the Model Jutsu app")

COMFY_VERSION = "v0.50.0"
COMFY_DIR = "/root/ComfyUI"
MODELS_DIR = "/models"
COMFY_URL = "http://127.0.0.1:8188"
MAX_SECONDS = 10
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
    .add_local_dir(custom_nodes, f"{COMFY_DIR}/custom_nodes/ComfyUI-ModelJutsu", ignore=["**/__pycache__/**"])
)
broker_image = modal.Image.debian_slim(python_version="3.12").pip_install("supabase==2.28.0", "modal==1.6.3", "fastapi==0.121.1").env({"H3_MODAL_REGION": REGION, "MODELJUTSU_RUNTIME_REGION": REGION})
broker_secret = modal.Secret.from_name("alphogenai-comfy-broker")


def build_workflow(video: str, photos: list[str], sentence: str, size: int, seconds: int, seed: int,
                   prompt_maker: bool, redraw_every_shot: bool, small_faces: bool, big_faces: list[bool]) -> dict:
    if not 1 <= seconds <= MAX_SECONDS:
        raise ValueError("MODELJUTSU_SECONDS_OUT_OF_RANGE")
    if not 1 <= len(photos) <= 9:
        raise ValueError("MODELJUTSU_REFERENCE_COUNT_OUT_OF_RANGE")
    if size not in (480, 768):
        raise ValueError("MODELJUTSU_SIZE_NOT_SUPPORTED")
    workflow = {
        "1": {"class_type": "LoadVideo", "inputs": {"file": video}},
        "5": {"class_type": "ModelJutsuCharacters", "inputs": {
            **{f"big_face_{i}": bool(big_faces[i - 1]) if i <= len(big_faces) else True for i in range(1, 5)},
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
        }},
        "16": {"class_type": "SaveVideo", "inputs": {"video": ["15" if small_faces else "14", 0], "filename_prefix": "modeljutsu/swap", "format": "auto", "format.codec": "auto"}},
    }
    if small_faces:
        workflow["15"] = {"class_type": "ModelJutsuSmallFaces", "inputs": {"video": ["14", 0], "plan": ["6", 0], "model": ["10", 0], "clip": ["11", 0], "vae": ["12", 0], "audio_vae": ["13", 0], "size": str(size)}}
    for index, name in enumerate(photos, 1):
        node_id = str(20 + index)
        slot = "character 1" if index == 1 else f"character 1 - image {index}"
        workflow[node_id] = {"class_type": "LoadImage", "inputs": {"image": name}}
        workflow["5"]["inputs"][f"character_1.{slot}"] = [node_id, 0]
    return workflow


@app.function(
    image=image, gpu="H100", cpu=CPU, memory=MEMORY_GIB * 1024,
    volumes={MODELS_DIR: volume.with_mount_options(read_only=True)},
    timeout=1800, max_containers=1, scaledown_window=10, retries=0, region=REGION,
    block_network=True, restrict_modal_access=True, single_use_containers=True,
)
def swap(files: dict[str, bytes], video: str, photos: list[str], sentence: str, size: int, seconds: int,
         seed: int, prompt_maker: bool = True, redraw_every_shot: bool = False,
         small_faces: bool = False, big_faces: list[bool] | None = None) -> dict:
    import subprocess
    import requests

    t0 = time.time()
    input_dir = Path(COMFY_DIR) / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        if "/" in name or "\\" in name or name in ("", ".", ".."):
            raise ValueError("INVALID_INPUT_NAME")
        input_path = input_dir / name
        input_path.write_bytes(data)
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
        workflow = build_workflow(video, photos, sentence, size, seconds, seed, prompt_maker, redraw_every_shot, small_faces, big_faces or [True] * 4)
        response = requests.post(f"{COMFY_URL}/prompt", json={"prompt": workflow}, timeout=30)
        response.raise_for_status()
        prompt_id = response.json()["prompt_id"]
        while True:
            if proc.poll() is not None:
                raise RuntimeError("COMFY_STOPPED")
            history = requests.get(f"{COMFY_URL}/history/{prompt_id}", timeout=60).json().get(prompt_id)
            if history:
                break
            time.sleep(3)
        if history["status"]["status_str"] == "error":
            return {"error": "COMFY_GENERATION_FAILED", "generation_seconds": round(time.time() - t0)}
        item = next(x for value in history["outputs"]["16"].values() for x in value if isinstance(x, dict) and "filename" in x)
        output = requests.get(f"{COMFY_URL}/view", params={key: item[key] for key in ("filename", "subfolder", "type")}, timeout=120)
        output.raise_for_status()
        return {"mp4": output.content, "generation_seconds": round(time.time() - t0)}
    finally:
        proc.terminate()


broker_secret = modal.Secret.from_name("alphagenai-modeljutsu-dispatch")
database_secret = modal.Secret.from_name("alphogenai-comfy-broker")

@app.function(image=broker_image, secrets=[broker_secret, database_secret], timeout=2100, retries=0, max_containers=1, region=REGION)
def broker(run_id: str):
    """Private DB-backed adapter used by the SaaS dispatcher."""
    import json
    import os
    from supabase import create_client

    db = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])
    if db.rpc("claim_comfy_admin_run", {"p_run": run_id}).execute().data is not True:
        return
    uploaded: list[str] = []
    finished = False
    try:
        row = db.table("comfy_runs").select("*").eq("id", run_id).single().execute().data
        params = row["params_effective"]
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
        result = swap.remote(files, video_name, photos, params["prompt"], int(params["size"]), int(params["seconds"]), int(params["seed"]), params["prompt_maker"] == "true", params["redraw_every_shot"] == "true", params["small_faces"] == "true", [bool(c.get("bigFace", True)) for c in characters])
        raw = result.get("mp4")
        if not isinstance(raw, bytes) or len(raw) > 100 * 1024 * 1024 or raw[4:8] != b"ftyp":
            raise ValueError("INVALID_OUTPUT")
        for role in ("raw", "final"):
            key = f"{row['user_id']}/{run_id}/{role}.mp4"
            db.storage.from_("comfy-outputs").upload(key, raw, {"content-type": "video/mp4", "cache-control": "no-store", "upsert": "false"})
            uploaded.append(key)
            db.table("comfy_assets").insert({"run_id": run_id, "owner_id": row["user_id"], "role": role, "storage_key": key}).execute()
        finished = db.rpc("finish_comfy_admin_run", {"p_run": run_id, "p_success": True, "p_error": None, "p_seconds": result.get("generation_seconds")}).execute().data is True
    except Exception:
        db.rpc("finish_comfy_admin_run", {"p_run": run_id, "p_success": False, "p_error": "GENERATION_FAILED", "p_seconds": None}).execute()
    finally:
        if not finished:
            if uploaded: db.storage.from_("comfy-outputs").remove(uploaded)
            db.table("comfy_assets").delete().eq("run_id", run_id).execute()


from fastapi import FastAPI, HTTPException

dispatch_api = FastAPI()

@dispatch_api.post("/")
async def dispatch_http(request: Request):
    import secrets
    import uuid
    expected = os.environ.get("COMFY_DISPATCH_SECRET", "")
    expected = os.environ.get("MODELJUTSU_DISPATCH_SECRET", "")
    if not expected or not secrets.compare_digest(request.headers.get("x-comfy-secret", ""), expected):
        raise HTTPException(401, "Unauthorized")
    try: body = await request.json()
    except Exception: raise HTTPException(400, "Invalid run")
    try: run_id = str(uuid.UUID(body["run_id"]))
    except (KeyError, ValueError, TypeError): raise HTTPException(400, "Invalid run")
    broker.spawn(run_id)
    return {"accepted": True}

@app.function(image=broker_image, secrets=[broker_secret], timeout=30, region=REGION)
@modal.asgi_app(label="alphagenai-modeljutsu-dispatch")
def dispatch():
    return dispatch_api
