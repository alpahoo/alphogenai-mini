"""Private Viggle Remake runtime for AlphoGenAI: character replacement in one take, from repainted frames.

Separate from ``modal_app.comfy.app`` and ``modal_app.modeljutsu_app``: deploying it changes neither.
Weights: a model derivative of MiniMax H3 (MiniMax H3 Community License). Nodes: Apache 2.0, unmodified.
Key frames can also be painted here with MiniMax-H3-Image, which has its OWN licence (Community License of 10 Nov 2026).

Manual deployment only, always as a module so the shared code is packaged:
    modal run -m modal_app.remake_app::prepare_models --env comfy-admin   (lists the weights; --download adds the missing ones)
    modal run -m modal_app.remake_app::check --env comfy-admin            (nodes and weights, no GPU)
    modal deploy -m modal_app.remake_app --env comfy-admin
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
    raise RuntimeError("Set H3_MODAL_REGION before loading the Remake app")

COMFY_VERSION = "v0.50.0"
COMFY_DIR = "/root/ComfyUI"
MODELS_DIR = "/models"
COMFY_URL = "http://127.0.0.1:8188"
UNET = "viggle_remake_swap_pruned_int8_convrot.safetensors"
ENCODER = "qwen3vl_32b_minimax_h3_int8_convrot.safetensors"
VIDEO_VAE, AUDIO_VAE = "minimax_h3_video_vae_fp16.safetensors", "minimax_h3_audio_vae_fp32.safetensors"
IMAGE_UNET, IMAGE_VAE = "minimax_h3_image_pruned_int8_convrot.safetensors", "minimax_h3_image_vae_fp16.safetensors"
WEIGHTS = (("diffusion_models", UNET), ("text_encoders", ENCODER), ("vae", VIDEO_VAE), ("vae", AUDIO_VAE),
           ("diffusion_models", IMAGE_UNET), ("vae", IMAGE_VAE))
BUCKET = "modeljutsu-inputs"
MAX_REFS = 4
# All below the SQL 30-minute deadline. 10 s took 163 s and 166 s on 28 Dec 2026.
START_WINDOW_SECONDS = 180
EXECUTOR_TIMEOUT_SECONDS = 900
TRANSFER_MARGIN_SECONDS = 75
BROKER_TIMEOUT_SECONDS = 1260
COLLECT_LIMIT = START_WINDOW_SECONDS + EXECUTOR_TIMEOUT_SECONDS + 20
MIN_REMAINING = EXECUTOR_TIMEOUT_SECONDS + 120
# Painting: every picture asked together shares one GPU start.
PAINT_TIMEOUT_SECONDS = 600
PAINT_BROKER_TIMEOUT_SECONDS = START_WINDOW_SECONDS + PAINT_TIMEOUT_SECONDS + 150
# 1440x2496: close to the 4 megapixels this model is tuned for, same shape as the clip, multiples of 32.
PAINT_SCALE = 3

app = modal.App("alphogenai-remake")
volume = modal.Volume.from_name(os.environ.get("MODELJUTSU_MODELS_VOLUME", "alphogenai-comfy-models"), create_if_missing=False)
custom_nodes = Path(__file__).parent / "remake" / "ComfyUI-Viggle-Remake"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0")
    .run_commands(
        f"git clone --depth 1 --branch {COMFY_VERSION} https://github.com/comfyanonymous/ComfyUI {COMFY_DIR}",
        f"pip install -r {COMFY_DIR}/requirements.txt",
    )
    .pip_install("requests==2.32.5", "fastapi==0.121.1", "huggingface_hub[hf_xet]")
    .env({"H3_MODAL_REGION": REGION})
    .add_local_python_source("modal_app.comfy")
    .add_local_dir(custom_nodes, f"{COMFY_DIR}/custom_nodes/ComfyUI-Viggle-Remake", ignore=["**/__pycache__/**"])
)
broker_image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ffmpeg")
    .pip_install("supabase==2.28.0", "modal==1.6.3", "fastapi==0.121.1", "opencv-python-headless==4.12.0.88", "numpy<2.3")
    .env({"H3_MODAL_REGION": REGION})
    .add_local_python_source("modal_app.comfy", "modal_app.remake")
)
# Same administrator, same site, same kind of work as Model Jutsu: the same dispatch secret.
dispatch_secret = modal.Secret.from_name("alphagenai-modeljutsu-dispatch")
database_secret = modal.Secret.from_name("alphogenai-comfy-broker")


def build_workflow(video: str, refs: list[str], pins: list[int], prompt: str, frames: int, seed: int) -> dict:
    """Viggle's own remake_swap graph, with the merged int8 weights (no LoRA)."""
    from modal_app.comfy import remake_limits as limits
    if not limits.valid_frames(frames):
        raise ValueError("REMAKE_FRAMES_NOT_SUPPORTED")
    if not 1 <= len(refs) <= MAX_REFS or len(pins) != len(refs):
        raise ValueError("REMAKE_REFERENCE_COUNT_OUT_OF_RANGE")
    if pins != sorted(set(pins)) or not all(0 <= pin < frames for pin in pins):
        raise ValueError("REMAKE_PIN_OUT_OF_RANGE")
    graph = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": UNET, "weight_dtype": "default"}},
        "3": {"class_type": "RemakeKeyframeUntil", "inputs": {"model": ["1", 0], "keyframe_until": 0.9}},
        "4": {"class_type": "CLIPLoader", "inputs": {"clip_name": ENCODER, "type": "minimax"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": VIDEO_VAE}},
        "6": {"class_type": "VAELoader", "inputs": {"vae_name": AUDIO_VAE}},
        "7": {"class_type": "LoadVideo", "inputs": {"file": video}},
        "8": {"class_type": "GetVideoComponents", "inputs": {"video": ["7", 0]}},
        "11": {"class_type": "RemakeConditioning", "inputs": {
            "clip": ["4", 0], "vae": ["5", 0], "audio_vae": ["6", 0], "source": ["8", 0], "audio": ["8", 1],
            "prompt": prompt, "pins": ", ".join(map(str, pins)), "frames": frames, "short_edge": 480}},
        "12": {"class_type": "RemakeNoise", "inputs": {"positive": ["11", 0], "seed": seed}},
        "13": {"class_type": "BasicGuider", "inputs": {"model": ["3", 0], "conditioning": ["11", 0]}},
        "14": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "15": {"class_type": "ManualSigmas", "inputs": {"sigmas": "1.0, 0.990476, 0.965243, 0.923077, 0.8, 0.631579, 0.0"}},
        "16": {"class_type": "SamplerCustomAdvanced", "inputs": {
            "noise": ["12", 0], "guider": ["13", 0], "sampler": ["14", 0], "sigmas": ["15", 0], "latent_image": ["11", 1]}},
        "17": {"class_type": "VAEDecode", "inputs": {"samples": ["16", 0], "vae": ["5", 0]}},
        "18": {"class_type": "VAEDecodeAudio", "inputs": {"samples": ["16", 0], "vae": ["6", 0]}},
        "19": {"class_type": "CreateVideo", "inputs": {"images": ["17", 0], "audio": ["18", 0], "fps": 24.0}},
        "20": {"class_type": "SaveVideo", "inputs": {"video": ["19", 0], "filename_prefix": "remake/swap", "format": "auto", "format.codec": "auto"}},
    }
    for index, name in enumerate(refs, 1):
        node = str(20 + index)
        graph[node] = {"class_type": "LoadImage", "inputs": {"image": name}}
        graph["11"]["inputs"][f"ref_{index}"] = [node, 0]
    return graph


def build_paint_workflow(jobs: list[dict], photos: list[str], width: int, height: int) -> dict:
    """Official MiniMax-H3-Image editing graph, once per picture. The loaders are shared: one model load."""
    if not 1 <= len(jobs) <= MAX_REFS or not 1 <= len(photos) <= 2:
        raise ValueError("REMAKE_REFERENCE_COUNT_OUT_OF_RANGE")
    if (width, height) not in ((480, 832), (832, 480)):
        raise ValueError("PHOTO_SIZE_NOT_SUPPORTED")
    graph = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": IMAGE_UNET, "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": ENCODER, "type": "minimax"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": IMAGE_VAE}},
    }
    for index, name in enumerate(photos):
        graph[str(4 + index)] = {"class_type": "LoadImage", "inputs": {"image": name}}
    for index, job in enumerate(jobs, 1):
        n = index * 10
        graph[f"{n}"] = {"class_type": "LoadImage", "inputs": {"image": job["source"]}}
        # <Picture 1> is the frame to repaint, then the photos.
        pictures = {f"images.image_{i}": [node, 0] for i, node in enumerate([f"{n}", *(str(4 + i) for i in range(len(photos)))], 1)}
        graph[f"{n + 1}"] = {"class_type": "MiniMaxH3ImageConditioning", "inputs": {
            "clip": ["2", 0], "vae": ["3", 0], "prompt": job["prompt"], "width": width * PAINT_SCALE, "height": height * PAINT_SCALE, **pictures}}
        graph[f"{n + 2}"] = {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": [f"{n + 1}", 0]}}
        graph[f"{n + 3}"] = {"class_type": "KSampler", "inputs": {
            "model": ["1", 0], "positive": [f"{n + 1}", 0], "negative": [f"{n + 2}", 0], "latent_image": [f"{n + 1}", 1],
            "seed": job["seed"], "steps": 6, "cfg": 1, "sampler_name": "euler", "scheduler": "simple", "denoise": 1}}
        graph[f"{n + 4}"] = {"class_type": "VAEDecode", "inputs": {"samples": [f"{n + 3}", 0], "vae": ["3", 0]}}
        graph[f"{n + 5}"] = {"class_type": "SaveImage", "inputs": {"images": [f"{n + 4}", 0], "filename_prefix": f"remake/paint_{index}"}}
    return graph


def start_comfy(*flags: str):
    import subprocess
    import requests

    config = Path("/root/remake_paths.yaml")
    config.write_text(f"lab:\n  base_path: {MODELS_DIR}\n  diffusion_models: diffusion_models\n  text_encoders: text_encoders\n  vae: vae\n", encoding="utf-8")
    proc = subprocess.Popen(["python", "main.py", "--listen", "127.0.0.1", "--port", "8188", "--disable-auto-launch",
                             "--extra-model-paths-config", str(config), *flags], cwd=COMFY_DIR)
    for _ in range(240):
        if proc.poll() is not None:
            raise RuntimeError("COMFY_START_FAILED")
        try:
            if requests.get(f"{COMFY_URL}/system_stats", timeout=2).ok:
                return proc
        except requests.RequestException:
            time.sleep(1)
    proc.terminate()
    raise RuntimeError("COMFY_START_TIMEOUT")


def workflow_problems(workflow: dict, info: dict) -> list[str]:
    """Missing nodes, missing or unknown inputs, weights absent from the volume."""
    problems = []
    for node in workflow.values():
        kind = node["class_type"]
        if kind not in info:
            problems.append(f"missing node: {kind}")
            continue
        spec = info[kind]["input"]
        known = {**spec.get("required", {}), **spec.get("optional", {})}
        problems += [f"{kind}: missing input {k}" for k in spec.get("required", {}) if k not in node["inputs"]]
        for key, value in node["inputs"].items():
            if key.split(".")[0] not in known:
                problems.append(f"{kind}: unknown input {key}")
                continue
            choices = known.get(key, [None])[0]
            if choices == "COMBO":
                choices = known[key][1].get("options")
            if isinstance(choices, list) and isinstance(value, str) and key not in ("file", "image") and value not in choices:
                problems.append(f"{kind}: {key}={value} is not available")
    return problems


@app.function(image=image, cpu=4, memory=16 * 1024, volumes={MODELS_DIR: volume.with_mount_options(read_only=True)}, timeout=600, region=REGION)
def check() -> list[str]:
    import requests

    proc = start_comfy("--cpu")
    try:
        info = requests.get(f"{COMFY_URL}/object_info", timeout=60).json()
        painting = build_paint_workflow([{"source": "a.png", "prompt": "x", "seed": 0}], ["b.png", "c.png"], 480, 832)
        problems = workflow_problems(build_workflow("a.mp4", ["a.png", "b.png"], [74, 216], "x", 243, 0), info) + workflow_problems(painting, info)
    finally:
        proc.terminate()
    print("PROBLEMS" if problems else "NO PROBLEM", *problems, sep="\n")
    return problems


@app.function(image=image, cpu=2, memory=8 * 1024, volumes={MODELS_DIR: volume}, timeout=3600, region=REGION)
def prepare_models(download: bool = False):
    """Lists the weights; with --download, adds the missing Remake weights. Never replaces or deletes a file."""
    import shutil
    from huggingface_hub import hf_hub_download

    sources = {UNET: ("Viggle/Viggle-Remake", f"int8/{UNET}"),
               ENCODER: ("Comfy-Org/MiniMax-H3", f"text_encoders/{ENCODER}"),
               IMAGE_UNET: ("Comfy-Org/MiniMax-H3-Image", f"diffusion_models/{IMAGE_UNET}"),
               IMAGE_VAE: ("Comfy-Org/MiniMax-H3-Image", f"vae/{IMAGE_VAE}")}
    for folder, name in WEIGHTS:
        target = Path(MODELS_DIR) / folder / name
        if not target.exists() and download and name in sources:
            repo, path = sources[name]
            temporary = f"{MODELS_DIR}/_tmp_remake"
            shutil.move(hf_hub_download(repo, path, local_dir=temporary), target)
            shutil.rmtree(temporary, ignore_errors=True)
            volume.commit()
        print(folder, name, target.stat().st_size if target.exists() else "MISSING")


def run_graph(workflow: dict, files: dict, output_nodes: list[str], time_limit: float) -> list[bytes]:
    """Run one graph in a fresh ComfyUI and return the file saved by each output node."""
    import requests

    t0 = time.time()
    input_dir = Path(COMFY_DIR) / "input"
    input_dir.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        if "/" in name or "\\" in name or name in ("", ".", ".."):
            raise ValueError("INVALID_INPUT_NAME")
        (input_dir / name).write_bytes(data)
    proc = start_comfy()
    try:
        response = requests.post(f"{COMFY_URL}/prompt", json={"prompt": workflow}, timeout=30)
        if not response.ok:
            print("remake_prompt_refused", response.text[:3000], flush=True)
            raise RuntimeError("COMFY_PROMPT_REFUSED")
        prompt_id = response.json()["prompt_id"]
        while True:
            if time.time() - t0 > time_limit:
                raise TimeoutError("GPU_EXECUTION_TIMEOUT")
            if proc.poll() is not None:
                raise RuntimeError("COMFY_STOPPED")
            history = requests.get(f"{COMFY_URL}/history/{prompt_id}", timeout=60).json().get(prompt_id)
            if history:
                break
            time.sleep(3)
        if history["status"]["status_str"] == "error":
            raise RuntimeError("COMFY_GENERATION_FAILED")
        results = []
        for node in output_nodes:
            item = next(x for value in history["outputs"][node].values() if isinstance(value, list) for x in value if isinstance(x, dict) and "filename" in x)
            output = requests.get(f"{COMFY_URL}/view", params={key: item[key] for key in ("filename", "subfolder", "type")}, timeout=120)
            output.raise_for_status()
            results.append(output.content)
        return results
    finally:
        proc.terminate()


@app.function(
    image=image, gpu="H100", cpu=8, memory=64 * 1024,
    volumes={MODELS_DIR: volume.with_mount_options(read_only=True)},
    timeout=EXECUTOR_TIMEOUT_SECONDS, max_containers=1, startup_timeout=120, region=REGION,
    block_network=True, restrict_modal_access=True, single_use_containers=True,
)
def swap(job: dict, start_before: float):
    """job: files, video, refs, pins, prompt, frames, seed."""
    t0 = time.time()
    # Publish the cancellation handle before model loading or generation starts.
    yield {"call_id": modal.current_function_call_id()}
    if time.time() >= start_before:
        raise TimeoutError("EXECUTOR_START_EXPIRED")
    from modal_app.comfy.transfer import output_frames  # Before any GPU work: a packaging error must not cost a render.
    workflow = build_workflow(job["video"], job["refs"], job["pins"], job["prompt"], job["frames"], job["seed"])
    video = run_graph(workflow, job["files"], ["20"], EXECUTOR_TIMEOUT_SECONDS - 25)[0]
    yield from output_frames({"mp4": video, "generation_seconds": round(time.time() - t0)})


@app.function(
    image=image, gpu="H100", cpu=8, memory=64 * 1024,
    volumes={MODELS_DIR: volume.with_mount_options(read_only=True)},
    timeout=PAINT_TIMEOUT_SECONDS, max_containers=1, startup_timeout=120, region=REGION,
    block_network=True, restrict_modal_access=True, single_use_containers=True,
)
def paint(job: dict, start_before: float):
    """job: files, jobs [{source, prompt, seed}], photos, width, height. The pictures come back stacked in one PNG."""
    import io

    t0 = time.time()
    yield {"call_id": modal.current_function_call_id()}
    if time.time() >= start_before:
        raise TimeoutError("EXECUTOR_START_EXPIRED")
    from PIL import Image
    from modal_app.comfy.transfer import output_frames
    workflow = build_paint_workflow(job["jobs"], job["photos"], job["width"], job["height"])
    outputs = run_graph(workflow, job["files"], [str(i * 10 + 5) for i in range(1, len(job["jobs"]) + 1)], PAINT_TIMEOUT_SECONDS - 25)
    width, height = job["width"] * PAINT_SCALE, job["height"] * PAINT_SCALE
    stack = Image.new("RGB", (width, height * len(outputs)))
    for index, raw in enumerate(outputs):
        stack.paste(Image.open(io.BytesIO(raw)).convert("RGB"), (0, height * index))
    buffer = io.BytesIO()
    stack.save(buffer, "PNG", compress_level=1)
    yield from output_frames({"png": buffer.getvalue(), "generation_seconds": round(time.time() - t0)})


ERROR_MARKERS = (
    "EXECUTION_DEADLINE_TOO_CLOSE", "EXECUTION_DEADLINE_MISSING", "EXECUTOR_START_EXPIRED", "GPU_EXECUTION_TIMEOUT",
    "COMFY_START_FAILED", "COMFY_START_TIMEOUT", "COMFY_STOPPED", "COMFY_GENERATION_FAILED", "COMFY_PROMPT_REFUSED",
    "INVALID_EXECUTOR_HANDLE", "INVALID_INPUT_NAME", "INVALID_OUTPUT", "INCOMPLETE_OUTPUT", "INVALID_DURATION", "MISSING_OUTPUTS",
    "REMAKE_FRAMES_NOT_SUPPORTED", "REMAKE_REFERENCE_COUNT_OUT_OF_RANGE", "REMAKE_PIN_OUT_OF_RANGE",
    "SOURCE_VIDEO_UNREADABLE", "SOURCE_VIDEO_TOO_SHORT", "IMAGE_UNREADABLE", "PHOTO_SIZE_NOT_SUPPORTED", "FRAME_OUT_OF_RANGE",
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


def database():
    from supabase import create_client
    return create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])


@app.function(image=broker_image, secrets=[dispatch_secret, database_secret], timeout=BROKER_TIMEOUT_SECONDS, retries=0, max_containers=1, region=REGION)
def broker(run_id: str):
    """Private DB-backed adapter used by the SaaS dispatcher."""
    import asyncio
    import json
    from modal_app.comfy.cancellable_stream import collect_stream

    def deadline_seconds(row: dict) -> float:
        value = row.get("execution_deadline")
        if not value:
            raise RuntimeError("EXECUTION_DEADLINE_MISSING")
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=timezone.utc)
        return parsed.timestamp() - time.time()

    db = database()
    if db.rpc("claim_comfy_admin_run", {"p_run": run_id}).execute().data is not True:
        return
    uploaded: list[str] = []
    finished = False
    try:
        row = db.table("comfy_runs").select("*").eq("id", run_id).single().execute().data
        params = row["params_effective"]
        if deadline_seconds(row) < MIN_REMAINING:
            raise TimeoutError("EXECUTION_DEADLINE_TOO_CLOSE")
        store = db.storage.from_(BUCKET)
        painted = json.loads(params["painted_json"])
        files = {"source.mp4": store.download(params["clip_path"])}
        for index, item in enumerate(painted, 1):
            files[f"painted_{index}.png"] = store.download(item["path"])
        job = {"files": files, "video": "source.mp4", "refs": [f"painted_{i}.png" for i in range(1, len(painted) + 1)],
               "pins": [int(item["frame"]) for item in painted], "prompt": params["prompt"],
               "frames": int(params["frames"]), "seed": int(params["seed"])}
        # Free check of the same inputs before a GPU is requested.
        build_workflow(job["video"], job["refs"], job["pins"], job["prompt"], job["frames"], job["seed"])

        def save_call_id(call_id: str):
            db.table("comfy_runs").update({"modal_call_id": call_id}).eq("id", run_id).execute()

        budget = min(COLLECT_LIMIT, deadline_seconds(row) - TRANSFER_MARGIN_SECONDS)
        result = asyncio.run(collect_stream(swap, job, save_call_id, START_WINDOW_SECONDS, budget))
        raw = result.get("mp4")
        if not isinstance(raw, bytes) or raw[4:8] != b"ftyp":
            raise ValueError("INVALID_OUTPUT")
        key = f"{row['user_id']}/{run_id}/final.mp4"
        db.storage.from_("comfy-outputs").upload(key, raw, {"content-type": "video/mp4", "cache-control": "no-store", "upsert": "false"})
        uploaded.append(key)
        db.table("comfy_assets").insert({"run_id": run_id, "owner_id": row["user_id"], "role": "final", "storage_key": key}).execute()
        finished = db.rpc("finish_comfy_admin_run", {"p_run": run_id, "p_success": True, "p_error": None, "p_seconds": result.get("generation_seconds")}).execute().data is True
    except Exception as error:
        code = error_code(error)
        print(f"remake_run_failed run={run_id} code={code}")
        db.rpc("finish_comfy_admin_run", {"p_run": run_id, "p_success": False, "p_error": code, "p_seconds": None}).execute()
    finally:
        if not finished:
            if uploaded:
                db.storage.from_("comfy-outputs").remove(uploaded)
            db.table("comfy_assets").delete().eq("run_id", run_id).execute()


def owned(path, owner: str) -> str:
    """Every file must be inside the administrator's own folder."""
    if not isinstance(path, str) or ".." in path or not path.startswith((f"{owner}/modeljutsu/", f"{owner}/remake/")):
        raise ValueError("INVALID_INPUT_NAME")
    return path


def media_step(step: str, body: dict, store) -> dict:
    """prepare: clip, contact sheet and photos. frame: one frame to paint. align: a painted frame put back in place."""
    import tempfile
    from modal_app.comfy.source_video import shown_size
    from modal_app.remake import media

    owner, folder = str(body["owner"]), owned(f"{body['folder']}/", str(body["owner"])).rstrip("/")

    def save(name: str, data: bytes, mime: str) -> str:
        path = f"{folder}/{name}"
        store.upload(path, data, {"content-type": mime, "cache-control": "no-store", "upsert": "true"})
        return path

    if step == "align":
        fixed, info = media.align(store.download(owned(body["source"], owner)), store.download(owned(body["painted"], owner)))
        return {"path": save(f"{body['name']}.png", fixed, "image/png"), "alignment": info}
    with tempfile.TemporaryDirectory() as work:
        local = Path(work)
        if step == "frame":
            (local / "full.mp4").write_bytes(store.download(owned(body["full"], owner)))
            index = int(body["frame"])
            return {"path": save(f"frame_{index}.png", media.frame_at(str(local / "full.mp4"), index), "image/png")}
        source = local / "source"
        source.write_bytes(store.download(owned(body["video"], owner)))
        photos = [media.reference_photo(store.download(owned(path, owner))) for path in body["photos"]]
        facts = media.prepare_clip(str(source), work, shown_size(str(source)))
        return {**facts, "clip": save("clip.mp4", (local / "clip.mp4").read_bytes(), "video/mp4"),
                "full": save("full.mp4", (local / "full.mp4").read_bytes(), "video/mp4"),
                "sheet": save("sheet.jpg", (local / "sheet.jpg").read_bytes(), "image/jpeg"),
                "photos": [save(f"photo_{i}.png", data, "image/png") for i, data in enumerate(photos, 1)]}


def paint_job(body: dict, store) -> dict:
    """Every free check, then the files: nothing is sent to a GPU if one of them is wrong."""
    owner = str(body["owner"])
    items, photos = body["pictures"], body["photos"]
    jobs = [{"source": f"frame_{i}.png", "prompt": str(item["prompt"]), "seed": int(item["seed"])} for i, item in enumerate(items, 1)]
    names = [f"photo_{i}.png" for i in range(1, len(photos) + 1)]
    build_paint_workflow(jobs, names, int(body["width"]), int(body["height"]))
    paths = [owned(path, owner) for path in (*(item["source"] for item in items), *photos)]
    files = {name: store.download(path) for name, path in zip([*(job["source"] for job in jobs), *names], paths)}
    return {"files": files, "jobs": jobs, "photos": names, "width": int(body["width"]), "height": int(body["height"])}


@app.function(image=broker_image, secrets=[database_secret], cpu=2, memory=4096, timeout=PAINT_BROKER_TIMEOUT_SECONDS, retries=0, max_containers=1, region=REGION)
def paint_broker(body: dict) -> dict:
    """Always answers: {pictures: {id: {path, alignment}}, seconds} or {error, seconds}."""
    import asyncio
    from modal_app.comfy.cancellable_stream import collect_stream
    from modal_app.remake import media

    asked = None

    def on_submitted(_call_id: str):
        nonlocal asked
        asked = time.time()

    try:
        store = database().storage.from_(BUCKET)
        folder = owned(f"{body['folder']}/", str(body["owner"])).rstrip("/")
        result = asyncio.run(collect_stream(paint, paint_job(body, store), on_submitted, START_WINDOW_SECONDS, START_WINDOW_SECONDS + PAINT_TIMEOUT_SECONDS + 20))
        stack, pictures = media.decode_image(result["png"]), {}
        height = stack.shape[0] // len(body["pictures"])
        for index, item in enumerate(body["pictures"]):
            fixed, info = media.align(store.download(item["source"]), media.encode_png(stack[index * height:(index + 1) * height]))
            path = f"{folder}/painted_{item['id']}.png"
            store.upload(path, fixed, {"content-type": "image/png", "cache-control": "no-store", "upsert": "true"})
            pictures[item["id"]] = {"path": path, "alignment": info}
        return {"pictures": pictures, "seconds": result["generation_seconds"]}
    except Exception as error:
        code = error_code(error)
        print(f"remake_paint_failed code={code}")
        free = asked is None or code == "GPU_START_TIMEOUT"
        return {"error": code, "seconds": 0 if free else min(PAINT_TIMEOUT_SECONDS, round(time.time() - asked))}


def paint_start(body: dict) -> dict:
    import uuid
    owner = str(body["owner"])
    owned(f"{body['folder']}/", owner)
    for item in body["pictures"]:
        item["id"] = str(uuid.UUID(item["id"]))  # Used in a file name.
        owned(item["source"], owner)
    for path in body["photos"]:
        owned(path, owner)
    build_paint_workflow([{"source": "x", **item} for item in body["pictures"]], body["photos"], int(body["width"]), int(body["height"]))
    return {"task_id": paint_broker.spawn(body).object_id}


def paint_result(body: dict) -> dict:
    import builtins
    import re
    task_id = str(body["task_id"])
    if not re.fullmatch(r"fc-[\w-]{1,100}", task_id):
        raise ValueError("INVALID_EXECUTOR_HANDLE")
    try:
        result = modal.FunctionCall.from_id(task_id).get(timeout=0)
    except (builtins.TimeoutError, modal.exception.TimeoutError) as error:
        if type(error) in (builtins.TimeoutError, modal.exception.TimeoutError):
            return {"status": "processing"}
        return {"status": "failed", "error": "GPU_EXECUTION_TIMEOUT", "seconds": PAINT_TIMEOUT_SECONDS}  # Broker stopped, or result expired.
    return {"status": "failed" if "error" in result else "ready", **result}


site_api = FastAPI()


async def authorized_body(request: Request) -> dict:
    import secrets
    expected = os.environ.get("MODELJUTSU_DISPATCH_SECRET", "")
    if not expected or not secrets.compare_digest(request.headers.get("x-comfy-secret", ""), expected):
        raise HTTPException(401, "Unauthorized")
    try:
        body = await request.json()
    except Exception:
        body = None
    if not isinstance(body, dict):
        raise HTTPException(400, "Invalid request")
    return body


@site_api.post("/")
async def dispatch_http(request: Request):
    import uuid
    body = await authorized_body(request)
    try:
        run_id = str(uuid.UUID(body["run_id"]))
    except (KeyError, ValueError, TypeError, AttributeError):
        raise HTTPException(400, "Invalid run")
    broker.spawn(run_id)
    return {"accepted": True}


@site_api.post("/media/{step}")
async def media_http(step: str, request: Request):
    from fastapi.concurrency import run_in_threadpool
    body = await authorized_body(request)
    if step not in ("prepare", "frame", "align", "paint", "paint_result"):
        raise HTTPException(404, "Unknown step")
    try:
        if step in ("paint", "paint_result"):
            return await run_in_threadpool(paint_start if step == "paint" else paint_result, body)
        return await run_in_threadpool(lambda: media_step(step, body, database().storage.from_(BUCKET)))
    except Exception as error:
        code = error_code(error)
        print(f"remake_media_failed step={step} code={code}")
        raise HTTPException(422, code)


@app.function(image=broker_image, secrets=[dispatch_secret, database_secret], cpu=4, memory=4096, timeout=150, region=REGION, max_containers=2)
@modal.concurrent(max_inputs=4)
@modal.asgi_app(label="alphogenai-remake-site")
def site():
    return site_api
