"""Private SimpliJutsu runtime for AlphoGenAI: swap a person or a thing, restyle, motion transfer, clips up to 30 s.

A render is driven by SimpliJutsu's own code (Apache 2.0, unmodified, fetched at a fixed commit) through
``modal_app/simplijutsu/render.mjs``: same graphs, same parts, same joining as their page, but no browser has to stay open.
Separate from the other AlphoGen apps: deploying it changes none of them.
Licences: Motion uses a LoRA whose licence forbids any hosted service, Restyle uses Qwen Image 2.1 (non-commercial):
administrators only, and Restyle for tests only.

Manual deployment only, always as a module so the shared code is packaged:
    modal run -m modal_app.simplijutsu_app::check --env comfy-admin      (graphs, weights, joining, transport: no GPU)
    modal deploy -m modal_app.simplijutsu_app --env comfy-admin
"""
from __future__ import annotations

import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path

import modal
from fastapi import FastAPI, HTTPException, Request

from modal_app.simplijutsu.jobs import LONGEST_RENDER_SECONDS, check_job, time_limit

REGION = os.environ.get("H3_MODAL_REGION")
if not REGION:
    raise RuntimeError("Set H3_MODAL_REGION before loading the SimpliJutsu app")

COMFY_VERSION = "v0.50.0"
COMFY_DIR, COMFY_URL = "/root/ComfyUI", "http://127.0.0.1:8188"
NODES_DIR = f"{COMFY_DIR}/custom_nodes"
STUDIO_DIR = f"{NODES_DIR}/SimpliJutsu"
DRIVER_DIR = "/root/driver"
MODELS_DIR, SITE_MODELS_DIR = "/models", "/site-models"
MODEL_FOLDERS = ("diffusion_models", "text_encoders", "vae", "loras", "checkpoints", "geometry_estimation", "background_removal")
# The versions SimpliJutsu names in its pack.
PACKS = (
    ("https://github.com/rgthree/rgthree-comfy.git", "d92cad68a6e92a1c5d4032d3ac53f79ea44b08e4", "rgthree-comfy"),
    ("https://github.com/kijai/ComfyUI-KJNodes.git", "ab72eda7ffad6280422d71ab7d54d3fb87c0ba18", "ComfyUI-KJNodes"),
    ("https://github.com/SimpliGen/SimpliJutsu.git", "8d378eed15b23cd88612bc16cbffd9ee15f321c8", "SimpliJutsu"),
)
NODE = "node-v24.7.0-linux-x64"
NODE_SHA256 = "8cf85258402e056efa041168c9b162a4e3b229ebfad5000850b8941c974e9d5a"

BUCKET = "modeljutsu-inputs"
START_WINDOW_SECONDS = 180
TRANSFER_MARGIN_SECONDS = 120
EXECUTOR_TIMEOUT_SECONDS = LONGEST_RENDER_SECONDS + 60
BROKER_TIMEOUT_SECONDS = START_WINDOW_SECONDS + EXECUTOR_TIMEOUT_SECONDS + 2 * TRANSFER_MARGIN_SECONDS

app = modal.App("alphogenai-simplijutsu")
# The 103 GB already checked for the trial installation: read, never copied nor written.
volume = modal.Volume.from_name("simplijutsu-models", environment_name="main")
# AlphoGen's own weights, for the approved character swap (render.mjs CHARACTER_LORA).
site_volume = modal.Volume.from_name("alphogenai-comfy-models")
WEIGHTS = {MODELS_DIR: volume.with_mount_options(read_only=True), SITE_MODELS_DIR: site_volume.with_mount_options(read_only=True)}

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "ffmpeg", "libgl1", "libglib2.0-0", "curl")
    .run_commands(
        f"git clone --depth 1 --branch {COMFY_VERSION} https://github.com/comfyanonymous/ComfyUI {COMFY_DIR}",
        f"pip install -r {COMFY_DIR}/requirements.txt",
        *(f"git clone {url} {NODES_DIR}/{name} && git -C {NODES_DIR}/{name} checkout -q {commit}" for url, commit, name in PACKS),
        f"pip install -r {NODES_DIR}/ComfyUI-KJNodes/requirements.txt",
        f"curl -fsSLO https://nodejs.org/dist/v24.7.0/{NODE}.tar.gz && echo '{NODE_SHA256}  {NODE}.tar.gz' | sha256sum -c"
        f" && tar -xzf {NODE}.tar.gz -C /usr/local --strip-components=1 && rm {NODE}.tar.gz",
        f"cd {STUDIO_DIR} && npm ci --omit=dev --ignore-scripts --no-audit --no-fund",  # the versions they locked
    )
    .pip_install("requests==2.32.5", "fastapi==0.121.1")
    .env({"H3_MODAL_REGION": REGION})
    .add_local_python_source("modal_app.comfy", "modal_app.simplijutsu")
    .add_local_dir(Path(__file__).parent / "simplijutsu", DRIVER_DIR, ignore=["**/__pycache__/**"])
)
broker_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install("supabase==2.28.0", "modal==1.6.3", "fastapi==0.121.1")
    .env({"H3_MODAL_REGION": REGION})
    .add_local_python_source("modal_app.comfy", "modal_app.simplijutsu")
)
# Same administrator, same site, same kind of work as Model Jutsu: the same dispatch secret.
dispatch_secret = modal.Secret.from_name("alphagenai-modeljutsu-dispatch")
database_secret = modal.Secret.from_name("alphogenai-comfy-broker")


def start_comfy(*flags: str):
    import subprocess
    import requests

    config = Path("/root/simplijutsu_paths.yaml")
    config.write_text(f"studio:\n  base_path: {MODELS_DIR}\n" + "".join(f"  {name}: {name}\n" for name in MODEL_FOLDERS)
                      + f"site:\n  base_path: {SITE_MODELS_DIR}\n  loras: loras\n", encoding="utf-8")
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


def drive(command: list[str], job: dict, comfy, seconds: float):
    """Run the driver to its end. Yields its progress, returns its result; stops it with ComfyUI, or when time is up."""
    import subprocess
    import threading

    driver = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
    stopped, over, limit = [], threading.Event(), time.time() + seconds

    def watch():
        while not over.wait(1):
            if comfy.poll() is not None or time.time() > limit:
                stopped.append("COMFY_STOPPED" if comfy.poll() is not None else "GPU_EXECUTION_TIMEOUT")
                driver.kill()
                return

    threading.Thread(target=watch, daemon=True).start()
    result = error = None
    try:
        driver.stdin.write(json.dumps(job))
        driver.stdin.close()
        for line in driver.stdout:
            message = json.loads(line)
            if "progress" in message:
                yield message
            result, error = message.get("result", result), message.get("error", error)
        driver.wait()
    finally:
        over.set()
        driver.kill()
    if stopped:
        raise RuntimeError(stopped[0])
    if error or result is None:
        print("simplijutsu_driver_failed", json.dumps(error), flush=True)  # Private Modal log; only the code goes further.
        raise DriverError((error or {}).get("code"))
    return result


class DriverError(RuntimeError):
    """A failure named by SimpliJutsu's code or ComfyUI: kept only when it reads as a code."""

    def __init__(self, code):
        text = re.sub(r"[^A-Z0-9]+", "_", re.sub(r"(?<=[a-z])(?=[A-Z])", "_", str(code or "")).upper()).strip("_")
        self.code = text[:80] or "RENDER_FAILED"
        super().__init__(self.code)


def render_job(job: dict, *flags: str):
    """Yields progress, returns the finished video."""
    started = time.time()
    uploads = Path(COMFY_DIR) / "input" / "simplijutsu" / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    wanted = {job["clip"]["file"], *job["pictures"]}
    if set(job["files"]) != wanted:
        raise ValueError("INVALID_INPUT_NAME")
    for name, data in job["files"].items():
        (uploads / name).write_bytes(data)
    fields = {key: value for key, value in job.items() if key != "files"}
    comfy = start_comfy(*flags)
    try:
        result = yield from drive(["node", f"{DRIVER_DIR}/render.mjs", STUDIO_DIR, COMFY_URL], fields, comfy, time_limit(job) - (time.time() - started))
        return (Path(COMFY_DIR) / result["handle"]).read_bytes()
    finally:
        comfy.terminate()


@app.function(
    image=image, gpu="H100", cpu=8, memory=64 * 1024,
    volumes=WEIGHTS,
    timeout=EXECUTOR_TIMEOUT_SECONDS, max_containers=1, startup_timeout=120, region=REGION,
    block_network=True, restrict_modal_access=True, single_use_containers=True,
)
def render(job: dict, start_before: float):
    """job: files, mode, clip {file, start, seconds}, pictures, sentence, size, removeBackground, greenScreen, seed."""
    yield from execute(job, start_before)


def execute(job: dict, start_before: float, *flags: str):
    t0 = time.time()
    # Publish the cancellation handle before model loading or generation starts.
    yield {"call_id": modal.current_function_call_id()}
    if time.time() >= start_before:
        raise TimeoutError("EXECUTOR_START_EXPIRED")
    from modal_app.comfy.transfer import output_frames  # Before any GPU work: a packaging error must not cost a render.
    check_job(job)
    video = yield from render_job(job, *flags)
    yield from output_frames({"mp4": video, "generation_seconds": round(time.time() - t0)})


# ---------------------------------------------------------------- free checks, no GPU
def test_files() -> dict:
    """A 12 s vertical clip with sound, padded to the weight of a real phone clip, and two pictures."""
    import subprocess
    import tempfile

    with tempfile.TemporaryDirectory() as work:
        clip, picture = f"{work}/clip.mp4", f"{work}/picture.png"
        run = lambda *args: subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)
        run("-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=30:duration=12", "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
            "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "25M", "-minrate", "25M", "-maxrate", "25M", "-bufsize", "25M",
            "-x264-params", "nal-hrd=cbr", "-pix_fmt", "yuv420p", "-c:a", "aac", clip)
        run("-f", "lavfi", "-i", "testsrc=size=768x1024", "-frames:v", "1", picture)
        return {"clip.mp4": Path(clip).read_bytes(), "a.png": Path(picture).read_bytes(), "b.png": Path(picture).read_bytes()}


def example(mode: str, files: dict, **changes) -> dict:
    pictures = ["a.png", "b.png"] if mode in ("people", "things") else ["a.png"]
    job = {"mode": mode, "clip": {"file": "clip.mp4", "start": 1, "seconds": 5}, "pictures": pictures, "sentence": "the man in the red coat",
           "size": "512p" if mode == "restyle" else "768p", "removeBackground": False, "greenScreen": False, "seed": 7, **changes}
    return {**job, "files": {name: files[name] for name in (job["clip"]["file"], *job["pictures"])}}


def add_rehearsal():
    link = Path(NODES_DIR) / "zz_rehearsal"
    if not link.exists():
        link.symlink_to(f"{DRIVER_DIR}/rehearsal")


@app.function(
    image=image, cpu=8, memory=32 * 1024, volumes=WEIGHTS, timeout=1200, region=REGION,
    startup_timeout=120, block_network=True, restrict_modal_access=True, single_use_containers=True,
)
def rehearse(job: dict, start_before: float):
    """The very path of `render`, same isolation, with stand-ins for the model: a grey video comes out."""
    add_rehearsal()
    yield from execute(job, start_before, "--cpu")


@app.function(image=image, cpu=4, memory=16 * 1024, volumes=WEIGHTS, timeout=900, region=REGION)
def validate_graphs(files: dict) -> dict:
    """The first graph of each mode and size, checked by ComfyUI itself: nodes, inputs, weights."""
    import subprocess
    from modal_app.simplijutsu.jobs import MODES

    add_rehearsal()
    uploads = Path(COMFY_DIR) / "input" / "simplijutsu" / "uploads"
    uploads.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        (uploads / name).write_bytes(data)
    comfy, answers = start_comfy("--cpu"), {}
    try:
        for mode, (_longest, _slots, sizes) in MODES.items():
            for size in sizes:
                job = {key: value for key, value in check_job(example(mode, files, size=size)).items() if key != "files"}
                run = subprocess.run(["node", f"{DRIVER_DIR}/validate.mjs", STUDIO_DIR, COMFY_URL], input=json.dumps(job), capture_output=True, text=True, timeout=120)
                answers[f"{mode} {size}"] = json.loads(run.stdout.splitlines()[-1]) if run.stdout.strip() else {"error": run.stderr[-1500:]}
    finally:
        comfy.terminate()
    return answers


@app.function(image=broker_image, cpu=2, memory=4096, timeout=1800, region=REGION)
def rehearse_transport(job: dict) -> tuple[bytes, list, float]:
    """The broker's side of the same path: stream, progress and file."""
    import asyncio
    from modal_app.comfy.cancellable_stream import collect_stream

    progress = []
    result = asyncio.run(collect_stream(rehearse, job, lambda _call_id: None, 300, 1500, progress.append))
    return result["mp4"], progress, result["generation_seconds"]


@app.function(image=broker_image, timeout=900, region=REGION)
def rehearse_cancel(job: dict) -> str:
    """A run cancelled once its driver is at work: the worker must really be stopped, as it would hold the GPU."""
    import asyncio
    from modal_app.comfy.cancellable_stream import collect_stream

    calls, progress = [], []
    try:
        asyncio.run(until_stopped(collect_stream(rehearse, job, calls.append, 300, 600, progress.append), lambda: not progress))
        return "NOT CANCELLED"
    except Exception as error:
        code = error_code(error)
    try:
        modal.FunctionCall.from_id(calls[0]).get(timeout=5)
        return f"{code}, worker finished"
    except Exception as error:
        return f"{code}, worker {type(error).__name__}"


@app.local_entrypoint()
def check(save: str = ""):
    import tempfile
    files = make_test_files.remote()
    print("clip", len(files["clip.mp4"]) // 1_000_000, "MB")
    graphs = validate_graphs.spawn(files)
    cancelled = rehearse_cancel.spawn(example("things", files, size="480p"))
    jobs = {
        "people 10 s, two parts, background removed": example("people", files, size="480p", clip={"file": "clip.mp4", "start": 0.5, "seconds": 10}, removeBackground=True, greenScreen=True),
        "things 5 s": example("things", files, size="480p"),
        "motion 5 s": example("motion", files, size="480p"),
    }
    folder = Path(save or tempfile.mkdtemp())
    for (name, _job), answer in zip(jobs.items(), rehearse_transport.map(jobs.values(), return_exceptions=True)):
        if isinstance(answer, BaseException):
            print("FAILED", name, repr(answer)[:500])
            continue
        video, progress, seconds = answer
        path = folder / f"{name.split(',')[0].replace(' ', '_')}.mp4"
        path.write_bytes(video)
        print("OK", name, f"{len(video)} bytes in {seconds} s", progress[-1], path)
    print("cancelled in the middle:", cancelled.get())
    for name, answer in graphs.get().items():
        print("OK" if "result" in answer else "FAILED", name, "" if "result" in answer else json.dumps(answer)[:1500])


@app.function(image=image, cpu=4, memory=4096, timeout=300, region=REGION)
def make_test_files() -> dict:
    return test_files()


# ---------------------------------------------------------------- the site's side
ERROR_MARKERS = (
    "EXECUTION_DEADLINE_TOO_CLOSE", "EXECUTION_DEADLINE_MISSING", "EXECUTOR_START_EXPIRED", "GPU_EXECUTION_TIMEOUT",
    "COMFY_START_FAILED", "COMFY_START_TIMEOUT", "COMFY_STOPPED", "INVALID_EXECUTOR_HANDLE", "INVALID_INPUT_NAME",
    "INVALID_OUTPUT", "INCOMPLETE_OUTPUT", "INVALID_DURATION", "MODE_NOT_SUPPORTED", "CLIP_WINDOW_OUT_OF_RANGE", "SECONDS_OUT_OF_RANGE",
    "PICTURE_COUNT_OUT_OF_RANGE", "SIZE_NOT_SUPPORTED", "SENTENCE_OUT_OF_RANGE", "INVALID_SEED", "INVALID_SWITCH",
)


def error_code(error: Exception) -> str:
    """Fixed, non-sensitive code for the run record; the message itself is never stored."""
    code = getattr(error, "code", None)
    if type(error).__name__ in ("StreamError", "DriverError") and isinstance(code, str):
        return code
    text = str(error)
    for marker in ERROR_MARKERS:
        if marker in text:
            return marker
    if type(error).__name__ == "AuthError" or "BlobCreate" in text:
        return "MODAL_AUTH_ERROR"
    return type(error).__name__.upper()[:80]


def owned(path, owner: str) -> str:
    """Every file must be inside the administrator's own folder."""
    if not isinstance(path, str) or ".." in path or not path.startswith(f"{owner}/simplijutsu/"):
        raise ValueError("INVALID_INPUT_NAME")
    return path


def job_from(params: dict, owner: str) -> tuple[dict, dict]:
    """A run's saved fields as a checked job, and where each of its files is stored."""
    pictures = [owned(path, owner) for path in json.loads(params["pictures_json"])]
    clip = owned(params["clip_path"], owner)
    named = lambda name, path: f"{name}.{path.rsplit('.', 1)[-1].lower()}"
    names = [named("clip", clip), *(named(f"picture_{i}", path) for i, path in enumerate(pictures, 1))]
    job = check_job({
        "mode": params["mode"], "clip": {"file": names[0], "start": params["start"], "seconds": params["seconds"]}, "pictures": names[1:],
        "sentence": params["sentence"], "size": params["size"], "seed": params["seed"],
        "removeBackground": params["remove_background"], "greenScreen": params["green_screen"],
    })
    return job, dict(zip(names, (clip, *pictures)))


async def until_stopped(work, still_running, every: float = 3):
    """The result of `work`, given up as soon as the run is no longer running: cancelled on the page, or expired.
    Giving up stops the GPU (cancellable_stream). A status that cannot be read never stops a paid render."""
    import asyncio
    from modal_app.comfy.cancellable_stream import StreamError

    task = asyncio.ensure_future(work)
    try:
        while not (await asyncio.wait({task}, timeout=every))[0]:
            try:
                running = await asyncio.to_thread(still_running)
            except Exception as error:
                print(f"simplijutsu_status_not_read {type(error).__name__}")
                continue
            if not running:
                raise StreamError("RUN_CANCELLED")
        return task.result()
    finally:
        if not task.done():
            task.cancel()
            await asyncio.wait({task})  # Until the GPU has been told to stop.
            if not task.cancelled() and task.exception():
                print(f"simplijutsu_gpu_stop_unconfirmed {error_code(task.exception())}")


def database():
    from supabase import create_client
    return create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SERVICE_ROLE_KEY"])


@app.function(image=broker_image, secrets=[dispatch_secret, database_secret], timeout=BROKER_TIMEOUT_SECONDS, retries=0, max_containers=1, region=REGION)
def broker(run_id: str):
    """Private DB-backed adapter used by the SaaS dispatcher. The migration adds comfy_runs.progress for this runtime."""
    import asyncio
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
        job, paths = job_from(row["params_effective"], row["user_id"])
        budget = START_WINDOW_SECONDS + time_limit(job) + 20
        if deadline_seconds(row) < budget + TRANSFER_MARGIN_SECONDS:
            raise TimeoutError("EXECUTION_DEADLINE_TOO_CLOSE")
        store = db.storage.from_(BUCKET)
        job["files"] = {name: store.download(path) for name, path in paths.items()}

        def save_call_id(call_id: str):
            db.table("comfy_runs").update({"modal_call_id": call_id}).eq("id", run_id).execute()

        def save_progress(progress: dict):
            try:
                db.table("comfy_runs").update({"progress": progress}).eq("id", run_id).execute()
            except Exception as error:  # What the page shows must never stop a paid render.
                print(f"simplijutsu_progress_not_saved run={run_id} {type(error).__name__}")

        watcher = database()  # Its own connection: it is read from another thread.

        def still_running() -> bool:
            return watcher.table("comfy_runs").select("status").eq("id", run_id).single().execute().data["status"] == "running"

        if not still_running():  # Cancelled while the files were being read.
            return
        result = asyncio.run(until_stopped(collect_stream(render, job, save_call_id, START_WINDOW_SECONDS, budget, save_progress), still_running))
        key = f"{row['user_id']}/{run_id}/final.mp4"
        db.storage.from_("comfy-outputs").upload(key, result["mp4"], {"content-type": "video/mp4", "cache-control": "no-store", "upsert": "false"})
        uploaded.append(key)
        db.table("comfy_assets").insert({"run_id": run_id, "owner_id": row["user_id"], "role": "final", "storage_key": key}).execute()
        finished = db.rpc("finish_comfy_admin_run", {"p_run": run_id, "p_success": True, "p_error": None, "p_seconds": result.get("generation_seconds")}).execute().data is True
    except Exception as error:
        code = error_code(error)
        print(f"simplijutsu_run_failed run={run_id} code={code}")
        db.rpc("finish_comfy_admin_run", {"p_run": run_id, "p_success": False, "p_error": code, "p_seconds": None}).execute()
    finally:
        if not finished:
            if uploaded:
                db.storage.from_("comfy-outputs").remove(uploaded)
            db.table("comfy_assets").delete().eq("run_id", run_id).execute()


site_api = FastAPI()


@site_api.post("/")
async def dispatch_http(request: Request):
    import secrets
    import uuid
    expected = os.environ.get("MODELJUTSU_DISPATCH_SECRET", "")
    if not expected or not secrets.compare_digest(request.headers.get("x-comfy-secret", ""), expected):
        raise HTTPException(401, "Unauthorized")
    try:
        run_id = str(uuid.UUID((await request.json())["run_id"]))
    except (KeyError, ValueError, TypeError, AttributeError):
        raise HTTPException(400, "Invalid run")
    broker.spawn(run_id)
    return {"accepted": True}


@app.function(image=broker_image, secrets=[dispatch_secret], timeout=150, region=REGION, max_containers=1)
@modal.concurrent(max_inputs=4)
@modal.asgi_app(label="alphogenai-simplijutsu-site")
def site():
    return site_api
