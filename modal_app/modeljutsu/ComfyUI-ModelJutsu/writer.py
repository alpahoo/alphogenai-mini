"""Model Jutsu Characters (the photos) and the prompt writer behind Model Jutsu Plan: a local vision LLM writes the H3 prompt from one
short sentence, the photos, frames of every shot and the spoken words. The result is checked before it is used."""
import importlib.util
import json
import logging
import math
import os
import re
import subprocess
import sys
import tempfile
import time

import numpy as np
import torch
import torch.nn.functional as F

import comfy.model_management as mm
import comfy.utils
import folder_paths
from comfy_api.latest import io, ui

from .cutout import cut_out as cut_out_picture
from . import faces as identity
from .light import shot_light
from .sweeps import add_whips, sweep_end, sweep_out, sweep_way
from .shots import find_cuts
from . import maker
from .prompting import (OUTFIT_QUESTION, OUTFIT_SYSTEM, QUICK_SHOT_FRAMES, TIME_RE, camera_issues, check_prompt, describe_issues, fmt_time,
                        insert_time, loose_shots, name_light, thin_shots, LONG_SHOT)

FPS = 24
MAX_PICTURES = 9                      # H3 reference limit
CHARACTERS = 4
# The writer: sampling at temperature 0.4, seed 22, MTP draft depth pinned at 3 = the setting of the passing v5
# montage run (folder 29). NOT reproducible: the same inputs gave different prompts with MTP auto, 3 and off. Greedy
# decoding is reproducible (the same 7450 characters twice) but writes thin shot entries (29-80 words) and the v5 30 s
# run with it went wrong (folder 30: wide shots replaced by close-ups, a shot 28 frames early); so greedy is NOT the
# default. Set WRITER_SAMPLING = {"sampling_mode": "off"} and WRITER_MTP = "off" to get an exactly repeatable prompt.
WRITER_MTP = "3"
WRITER_SAMPLING = {"sampling_mode": "on", "temperature": 0.4, "top_k": 40, "top_p": 0.9, "min_p": 0.05,
                   "repetition_penalty": 1.05, "presence_penalty": 0.0}
MAX_SHOT_FRAMES = 40                  # frames of the source the prompt writer sees (about one per second of each shot)
CATEGORY = "Model Jutsu"
NOT_CONNECTED = object()              # lazy inputs: absent (not connected) vs None (connected, not evaluated yet)

Characters = io.Custom("MODELJUTSU_CHARACTERS")


# ---------------------------------------------------------------- image helpers

def _fit(img, long_side):
    """[1,H,W,3] -> long side at most long_side (never upscaled)."""
    h, w = img.shape[1], img.shape[2]
    s = min(1.0, long_side / max(h, w))
    if s >= 1.0:
        return img[:1]
    nh, nw = max(28, int(round(h * s / 2) * 2)), max(28, int(round(w * s / 2) * 2))
    return comfy.utils.common_upscale(img[:1].movedim(-1, 1), nw, nh, "lanczos", "disabled").movedim(1, -1)


def _label(img, text):
    """Caption bar on top of the image, so the vision model can never mix up which picture is which."""
    from PIL import Image, ImageDraw, ImageFont
    pil = Image.fromarray((img[0].clamp(0, 1).cpu().numpy() * 255).astype(np.uint8))
    bar = max(28, pil.height // 12)
    out = Image.new("RGB", (pil.width, pil.height + bar), (0, 0, 0))
    out.paste(pil, (0, bar))
    draw = ImageDraw.Draw(out)
    size = int(bar * 0.62)
    try:
        font = ImageFont.truetype("arialbd.ttf", size)
        while size > 10 and draw.textlength(text, font=font) > pil.width - 16:     # shrink to fit narrow pictures
            size -= 1
            font = ImageFont.truetype("arialbd.ttf", size)
    except OSError:
        font = ImageFont.load_default()
    draw.text((8, (bar - size) / 2), text, fill=(255, 255, 0), font=font)
    return torch.from_numpy(np.asarray(out).astype(np.float32) / 255.0)[None]


def _strip(images, height):
    tiles = [comfy.utils.common_upscale(im[:1].movedim(-1, 1), max(16, int(im.shape[2] * height / im.shape[1])), height,
                                        "lanczos", "disabled").movedim(1, -1) for im in images]
    return torch.cat(tiles, dim=2)


# ---------------------------------------------------------------- source analysis

def find_shots(frames, n, threshold):
    """Exact cut frames (shots.py). A vision LLM sees video at ~1 fps and cannot time cuts, so the [Shot n] times come
    from here. Hard cuts, whip pans and (v4) shots as short as 4 frames; a flash, a hair flip or a whip that returns
    to the same look is not a cut."""
    small = torch.cat([F.interpolate(frames[a:min(n, a + 64)].movedim(-1, 1).float(), size=(36, 64), mode="area")
                       .clamp(0, 1).movedim(1, -1) for a in range(0, n, 64)]).cpu().numpy()
    b = [0] + find_cuts(small, threshold) + [n]
    shots = [{"index": k + 1, "start_frame": b[k], "end_frame": b[k + 1], "start": b[k] / FPS, "end": b[k + 1] / FPS}
             for k in range(len(b) - 1)]
    for s in shots[1:]:
        s["lands"] = sweep_end(frames, s["start_frame"], s["end_frame"])
        s["lands_way"] = s["lands"] and sweep_way(frames, s["start_frame"])
    for s in shots:
        s["whip"] = sweep_out(frames, s["start_frame"], s["end_frame"])
    return shots


TRANSCRIBE_SCRIPT = r"""
import json, sys
import numpy as np
from faster_whisper import WhisperModel
pcm, model, lang = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    m = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=12, local_files_only=True)
except Exception:                                       # not downloaded yet
    m = WhisperModel(model, device="cpu", compute_type="int8", cpu_threads=12)
segs, info = m.transcribe(np.fromfile(pcm, dtype=np.float32), word_timestamps=True, beam_size=5, language=(lang or None),
                          vad_filter=True, condition_on_previous_text=False)
out = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip(), "p": round(float(s.avg_logprob), 2),
        "nospeech": round(float(s.no_speech_prob), 2), "words": len(s.words or [])} for s in segs]
print(json.dumps({"language": info.language, "segments": out}))
"""


def whisper_python():
    """The Python that has faster-whisper: MODELJUTSU_WHISPER_PY (a separate venv), else ComfyUI's own Python if
    faster-whisper is installed there, else None (the prompt is then written without the spoken words)."""
    note = os.path.join(os.path.dirname(os.path.abspath(__file__)), "whisper_python.txt")       # optional: a path, one line
    for py in (os.environ.get("MODELJUTSU_WHISPER_PY", ""), open(note).read().strip() if os.path.isfile(note) else ""):
        if py and os.path.isfile(py):
            return py
    if importlib.util.find_spec("faster_whisper") is not None:
        return sys.executable
    return None


def transcribe(audio, model, language):
    """Spoken words with times (faster-whisper on CPU, in its own process). Goes into the prompt's <d> lines for lip-sync."""
    if model == "off" or audio is None:
        return ""
    py = whisper_python()
    if py is None:
        raise FileNotFoundError("faster-whisper is not installed")
    import comfy.audio
    wave = audio["waveform"][0].float().mean(0, keepdim=True)
    wave = comfy.audio.resample(wave[None], audio["sample_rate"], 16000)[0, 0].cpu().numpy().astype(np.float32)
    with tempfile.TemporaryDirectory() as td:
        pcm, script = os.path.join(td, "a.f32"), os.path.join(td, "t.py")
        wave.tofile(pcm)
        with open(script, "w", encoding="utf-8") as fh:
            fh.write(TRANSCRIBE_SCRIPT)
        r = subprocess.run([py, script, pcm, model, language.strip()], capture_output=True, text=True,
                           encoding="utf-8", timeout=1800)
    if r.returncode != 0:
        raise RuntimeError("faster-whisper failed: " + r.stderr[-1500:])
    data = json.loads(r.stdout.strip().splitlines()[-1])
    lines = [f"{fmt_time(s['start'])}-{fmt_time(s['end'])}  {s['text']}" for s in data["segments"]
             if s["text"] and s["nospeech"] < 0.75       # real speech and singing stay under 0.55; a line "heard" in noise is around 0.9
             and not (s.get("words", 2) <= 1 and s["end"] - s["start"] < 1.0 and s["p"] < -0.45)]
    # ^ one short, unsure word is music heard as a word (21 Dec, 16 clips: the only such line was a 0.4 s word in a song,
    #   p -0.55; every real line, talk, rap and film dialogue, had p -0.12 to -0.35 and none was one short word)
    return f"(language: {data['language']})\n" + "\n".join(lines) if lines else ""


# ---------------------------------------------------------------- nodes

_CUTOUT_CACHE = {}


def _cutout_model():
    """BiRefNet, the model of ComfyUI's Remove Background node, from models/background_removal."""
    files = folder_paths.get_filename_list("background_removal")
    if not files:
        raise ValueError("The Characters node cuts every person out of their photo and needs birefnet.safetensors in ComfyUI/models/background_removal.")
    name = next((f for f in files if "birefnet" in f.lower()), files[0])
    if name not in _CUTOUT_CACHE:
        from comfy.bg_removal_model import load
        model = load(folder_paths.get_full_path_or_raise("background_removal", name))
        if model is None:
            raise RuntimeError(f"{name} is not a background removal model")
        _CUTOUT_CACHE.clear()
        _CUTOUT_CACHE[name] = model
    return _CUTOUT_CACHE[name]


def _slots(c):
    """The slot names of one character, as they are shown on the node: the next one appears when one is connected."""
    return [f"character {c}"] + [f"character {c} - image {i}" for i in range(2, MAX_PICTURES + 1)]


class ModelJutsuCharacters(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ModelJutsuCharacters",
            display_name="Model Jutsu Characters",
            category=CATEGORY,
            description=f"The new people, up to {CHARACTERS}. Connect an image to a character and a slot for another image of the same "
                        f"character appears below it; using it is up to you. H3 takes {MAX_PICTURES} images in all. Every person is cut out "
                        "of the background and put on plain grey, so the background of an image cannot leak into the video.",
            inputs=[
                io.Autogrow.Input(f"character_{c}", optional=True, template=io.Autogrow.TemplateNames(
                    input=io.Image.Input("image", tooltip=f"A clear image of character {c}: face visible, full body if the outfit should come "
                                                          "from it. More images of the same character are optional."),
                    names=_slots(c), min=0))
                for c in range(1, CHARACTERS + 1)
            ] + [
                io.Boolean.Input(f"big_face_{c}", display_name=f"character {c} big face", default=True, label_on="on", label_off="off",
                                 tooltip=f"on = H3 also gets a big close-up of character {c}'s face, cut from the same image, so the face looks more "
                                         "like the image. off = only the image. The background is always cut away.")
                for c in range(1, CHARACTERS + 1)
            ],
            outputs=[Characters.Output(display_name="characters")],
        )

    @classmethod
    def execute(cls, **inputs) -> io.NodeOutput:
        pics, people = [], []
        for c in range(1, CHARACTERS + 1):
            given = inputs.get(f"character_{c}") or {}
            images = [given[s][:1, :, :, :3] for s in _slots(c) if given.get(s) is not None]
            if not images:
                continue
            people.append((c, list(range(len(pics) + 1, len(pics) + len(images) + 1))))
            for k, img in enumerate(images, 1):
                img, note = cut_out_picture(img, _cutout_model().encode_image)
                logging.info(f"Model Jutsu Characters: character {c}, image {k}: {note}")
                pics.append({"person": c, "image": img, "label": f"CHARACTER {c}" + (f" - IMAGE {k}" if len(images) > 1 else "")})
        if not pics:
            raise ValueError("Connect an image to character 1.")
        if len(pics) > MAX_PICTURES:
            raise ValueError(f"{len(pics)} images are connected, but H3 takes at most {MAX_PICTURES} in all. Disconnect {len(pics) - MAX_PICTURES}.")
        big_face_off = ""
        try:                                                    # big face needs insightface; without it the photos alone are used
            identity.head_pictures([d for d in pics if inputs.get(f"big_face_{d['person']}", True)])
        except Exception as e:                                  # its face model could not be downloaded
            big_face_off = f"BIG FACE IS OFF: {e}"
            logging.warning("Model Jutsu: " + big_face_off)
        preview = _strip([_label(_fit(d["image"], 640), d["label"]) for d in pics], 320)
        return io.NodeOutput({"pictures": pics, "people": people, "big_face_off": big_face_off}, ui=ui.PreviewImage(preview, cls=cls))


def check_names(text, people):
    """The sentence may only name characters that have an image."""
    for m in re.finditer(r"@?\bcharacters?\s*#?(\d+(?:\s*(?:,\s*and|,|and|&|\+)\s*\d+(?!\s*\w))*)", text or "", flags=re.I):
        for c in map(int, re.findall(r"\d+", m.group(1))):
            if c not in [k for k, _ in people]:
                raise ValueError(f"Your sentence says Character {c}, but no image is connected to character {c}.")
    return (text or "").strip()


TIME_SYSTEM = ("You time events in video frames. You are shown frames of one shot of a video, each with a yellow caption "
               "bar that gives its exact time. Answer with one time only, in the form MM:SS.mmm, and nothing else.")


def shot_frames(source, n, shots, budget=MAX_SHOT_FRAMES):
    """Frames the prompt writer sees: about one per second of every shot (at least one per shot), at most `budget`
    in all, so it can time a camera move inside a long shot. -> [(frame_index, shot)]"""
    # AlphoGen: two per second in a long shot, where every gesture needs its time
    want = [1 if s["end_frame"] - s["start_frame"] < 12 else max(3, math.ceil((s["end_frame"] - s["start_frame"]) / FPS *
                                                                              (2 if s["end_frame"] - s["start_frame"] > LONG_SHOT * FPS else 1)))
            for s in shots]
    while sum(want) > budget and max(want) > 1:
        k = want.index(max(want))
        want[k] -= 1
    out = []
    for s, k in zip(shots, want):
        a = s.get("lands") or s["start_frame"]               # not the blur of a camera sweep
        span = max(1, s["end_frame"] - a)
        out += [(min(n - 1, a + int(span * (j + 0.5) / k)), s) for j in range(k)]
    return out


class Writer:
    """Writes and checks the H3 prompt of a whole clip."""
    @classmethod
    def _fresh_writer(cls, report, hidden):
        """The prompt writer's copy in memory is damaged (it answers gibberish): load a new copy from disk and go on."""
        import nodes as comfy_nodes
        from server import PromptServer
        link = hidden.prompt[hidden.unique_id]["inputs"]["writer"]
        loader = hidden.prompt[link[0]]
        if loader["class_type"] != "CLIPLoader":
            raise ValueError("The prompt writer's copy in memory is damaged (it answers gibberish). Restart ComfyUI and run again.")
        mm.unload_all_models()
        mm.soft_empty_cache()
        PromptServer.instance.prompt_queue.set_flag("free_memory", True)      # the damaged copy goes when this run ends
        report.append("the prompt writer answered gibberish: loaded again from disk")
        i = loader["inputs"]
        return comfy_nodes.CLIPLoader().load_clip(i["clip_name"], i.get("type", "stable_diffusion"), i.get("device", "default"))[0]

    @staticmethod
    def _generate(clip, user, images, max_length, thinking, seed, system):
        from comfy.cli_args import args
        from comfy_extras.nodes_textgen import TextGenerateV2
        # the writer does not fit on the card: ComfyUI's two speed-ups for text (recorded GPU steps, drafts) then give gibberish (4 Dec)
        small = mm.get_total_memory(mm.get_torch_device()) < 20 * 2**30
        before = args.disable_comfy_compiler, args.disable_cuda_graphs
        if small:
            args.disable_comfy_compiler = args.disable_cuda_graphs = True
        try:
            out = TextGenerateV2.execute(clip=clip, prompt=user, max_length=max_length,
                                         sampling_mode=WRITER_SAMPLING if WRITER_SAMPLING["sampling_mode"] == "off" else
                                         dict(WRITER_SAMPLING, seed=seed),
                                         thinking=thinking, use_default_template=True, mtp="off" if small else WRITER_MTP,
                                         system_prompt=system, images={f"image{i + 1}": im for i, im in enumerate(images)})
        finally:
            args.disable_comfy_compiler, args.disable_cuda_graphs = before
        res = getattr(out, "result", out)
        return res[0], (res[1] if len(res) > 1 else "")

    @classmethod
    def _outfit_shown(cls, clip, image, seed):
        """Ask the writer whether this picture shows the person's outfit (YES/NO). 30 s two men (v3): Person 1's
        webcam crop shows no clothes, the writer invented a white top and H3 drifted back to the source shirt."""
        text, _ = cls._generate(clip, OUTFIT_QUESTION, [_fit(image, 896)], 16, False, seed, system=OUTFIT_SYSTEM)
        word = (text or "").strip().upper()
        return False if word.startswith("NO") else True if word.startswith("YES") else None

    @classmethod
    def _time_of(cls, clip, source, n, shot, sentence, seed):
        """Ask the writer once, with dense frames of that one shot, when an untimed camera move happens."""
        a, b = shot["start_frame"], shot["end_frame"]
        k = min(16, max(2, math.ceil((b - a) / 12)))                    # about one frame per half second
        idx = [min(n - 1, a + int((b - a) * (j + 0.5) / k)) for j in range(k)]
        images = [_label(_fit(source[i:i + 1], 512), f"VIDEO 1  SHOT {shot['index']}  {fmt_time(i / FPS)}") for i in idx]
        user = (f"[Shot {shot['index']}] of the video runs from {fmt_time(shot['start'])} to {fmt_time(shot['end'])}. "
                f"You are shown {k} frames of it in time order, each captioned with its time.\n"
                f"This sentence describes a camera move or framing change inside the shot:\n\"{sentence}\"\n"
                f"At what time does it start? Answer with the time only, as MM:SS.mmm.")
        text, _ = cls._generate(clip, user, images, 256, False, seed, system=TIME_SYSTEM)
        m = TIME_RE.search(text or "")
        if not m:
            return None
        t = int(m.group(1)) * 60 + int(m.group(2)) + float("0." + m.group(3))
        return t if shot["start"] + 0.04 <= t <= shot["end"] - 0.04 else None

    @classmethod
    def _photos(cls, writer, characters, report, seed, fresh):
        """Each character from their own photo alone: {character: read_photo + shown, outfit_picture}. fresh() = a new copy of the writer"""
        out = {}
        for c, numbers in characters["people"]:
            best = None
            for i in numbers:                                   # several photos: the looks of the first, the clothes of the first that shows them
                image = characters["pictures"][i - 1]["image"]
                shown = cls._outfit_shown(writer, image, seed)
                if shown is None:                               # not even YES or NO: the copy in memory is damaged
                    writer = fresh()
                    shown = cls._outfit_shown(writer, image, seed)
                if best is not None and not shown:
                    continue
                for t in range(3):
                    text, _ = cls._generate(writer, maker.PHOTO_QUESTION, [_fit(image, 896)], 700, t == 1, seed + t, system=maker.PHOTO_SYSTEM)
                    photo = maker.read_photo(text)
                    if photo:
                        break
                if photo is None:
                    raise ValueError(f"The prompt writer could not describe the photo of Character {c}. Run again, or use a clearer photo.")
                if best is None:
                    best = dict(photo, shown=bool(shown), outfit_picture=i)
                else:
                    best.update(clothes=photo["clothes"], accessories=photo["accessories"], shown=True, outfit_picture=i)
                if best["shown"]:
                    break
            out[c] = best
            report.append(f"photo of Character {c}: {best['who']}, {best['looks']}")
        return out, writer

    @classmethod
    def _ask(cls, writer, system, user, images, read, what, seed, max_length, thinking, report, fresh):
        """One question with two more chances. read(text, last) -> (answer, errors)"""
        t0, retry, text = time.time(), user, ""
        for t in range(3):
            text, _ = cls._generate(writer, retry, images, max_length, thinking and t != 1, seed + t, system=system)
            answer, errors = read(text, t == 2)
            if not errors:
                report.append(f"{what}: {time.time() - t0:.0f} s" + ("", ", second try", ", third try")[t])
                return answer, writer
            if sum(ord(x) > 0x2E80 for x in text or "") > 100:  # gibberish: the writer's copy in memory is damaged
                writer, retry = fresh(), user
            else:
                retry = user + "\n\nYOUR PREVIOUS ANSWER HAD THESE ERRORS, FIX THEM:\n- " + "\n- ".join(errors) + "\n\nPREVIOUS ANSWER:\n" + (text or "")[:12000]
        raise ValueError(f"The prompt writer failed three times ({what}). Run again, or write the sentence more simply:\n- " + "\n- ".join(errors) + "\n\n" + (text or "")[:3000])

    @classmethod
    def _make(cls, hidden, characters, source, n, shots, audio, instruction, writer, seed, thinking, report):
        """The prompt from one short sentence (see maker.py)"""
        duration, t0 = n / FPS, time.time()
        try:
            words = transcribe(audio, "large-v3", "")
            report.append(f"speech: {time.time() - t0:.0f} s, {max(0, len(words.splitlines()) - 1)} line(s)")
        except FileNotFoundError:
            words = ""
            report.append("speech: faster-whisper is not installed, so the prompt has no spoken words "
                          "(pip install faster-whisper, or set MODELJUTSU_WHISPER_PY)")
        except Exception as e:                                  # it could not run: the video is made anyway, with its own sound
            words = ""
            report.append(f"speech: could not be read, so the prompt has no spoken words ({str(e)[-300:]})")

        def fresh():
            return cls._fresh_writer(report, hidden)
        photos, writer = cls._photos(writer, characters, report, seed, fresh)
        people, frames = characters["people"], shot_frames(source, n, shots)
        size = 640 if len(frames) <= 24 else 512                # about one frame per second, captioned with shot and time
        seen = [_label(_fit(source[k:k + 1], size), f"VIDEO  SHOT {s['index']}  {fmt_time(k / FPS)}") for k, s in frames]
        faces = [_label(_fit(characters["pictures"][photos[c]["outfit_picture"] - 1]["image"], 768), f"CHARACTER {c}") for c, _ in people]

        def read_cast(text, last):
            rows, wishes, errors = maker.read_cast(text, people, len(shots))
            return (rows, wishes), errors
        (rows, wishes), writer = cls._ask(writer, maker.CAST_SYSTEM, maker.cast_message(instruction, people, photos, shots, duration), faces + seen,
                                          read_cast, "who is who", seed, 6000, thinking, report, fresh)
        cast = [dict(character=c, pictures=numbers, outfit_picture=photos[c]["outfit_picture"], photo=photos[c], row=rows[c], dress=maker.dress(rows[c], photos[c]))
                for c, numbers in people if c in rows]
        report[0:0] = ["WHAT I UNDERSTOOD"] + [maker.understood(p["character"], p) for p in cast] + \
            [f"Character {c} is not used: nobody left in the video to replace" for c, _ in people if c not in rows] + \
            ([f"also: {wishes}"] if wishes else []) + ["DETAILS"]
        try:
            light = shot_light(source, frames)                  # a blue club, a pink stage: measured on the faces
        except Exception as e:                                  # its face model could not be downloaded
            light = {}
            report.append(f"coloured light was not measured (only needed for clubs and stages): {e}")

        def read_shots(text, last):
            parts, errors = maker.read_shots(text, len(cast), shots, last, [p["row"]["shots"] for p in cast])
            if errors:
                return None, errors
            if last:
                report.append("the prompt writer made mistakes twice, so small gaps may have been filled in: read the prompt below")
            prompt = maker.assemble(cast, parts, shots, duration, light)
            prompt, invented = maker.only_heard(prompt, words.split("\n", 1)[-1])
            prompt = maker.time_lines(prompt, words, shots)
            report.extend(f"left out, nobody said it: \"{t[:80]}\"" for t in invented)
            prompt, errors = check_prompt(prompt, len(characters["pictures"]), shots, duration)
            if not errors and not tried and not last:           # too short: ask once more, but a short shot is never a failure
                tried.append(1)
                errors = thin_shots(prompt, shots) + loose_shots(prompt, shots)
            return prompt, errors
        tried = []
        user = maker.shots_message(cast, shots, duration, words, wishes, QUICK_SHOT_FRAMES)
        prompt, writer = cls._ask(writer, maker.SHOTS_SYSTEM, user, seen, read_shots, "the shots", seed, 4000 + 400 * len(shots), thinking, report, fresh)
        for shot_no, sentence, why in camera_issues(prompt, shots):       # an untimed camera move: ask for that one time
            shot = shots[shot_no - 1]
            t = cls._time_of(writer, source, n, shot, sentence, seed)
            report.append(f"[Shot {shot_no}]: " + (f"no time found for \"{sentence[:80]}\", set to the middle of the shot" if t is None else
                                                   f"camera move timed at {fmt_time(t)}: \"{sentence[:80]}\""))
            prompt = insert_time(prompt, sentence, (shot["start"] + shot["end"]) / 2 if t is None else t)
        prompt, whips = add_whips(prompt, shots)                # a whip in a shot's last frames: seen by nobody at one frame a second
        report.extend(f"[Shot {k}]: fast camera move timed at {t}, to the {way}" for k, t, way in whips)
        if light:
            prompt, done = name_light(prompt, light)
            report.append("coloured light on the faces: " + ", ".join(f"{light[n]} in shot {n}" for n in done))
        return prompt

    @classmethod
    def write(cls, hidden, characters, source, audio, instruction, own_prompt, writer, seed=22, thinking=True):
        """-> prompt, cuts (first frame of every shot after the first), report lines"""
        n = len(source)
        shots = find_shots(source, n, 0.20)
        report = [f"{n / FPS:.2f} s, {len(shots)} shot(s)" + (": cuts at " + ", ".join(fmt_time(s["start"]) for s in shots[1:]) if len(shots) > 1 else "")]
        if own_prompt.strip():
            prompt, errors = check_prompt(own_prompt, len(characters["pictures"]), shots, n / FPS)
            if errors and errors[0].startswith("missing section"):
                errors = ["this is not a full H3 prompt. For a simple sentence, turn prompt maker on"]
            report += ["your own prompt, in your own words"] + [f"WARNING: {e}" for e in errors + describe_issues(camera_issues(prompt, shots))]
        else:
            if writer is None or writer is NOT_CONNECTED:
                raise ValueError("Prompt maker needs the vision model on 'writer' (Load CLIP: qwen3.8_27b_w4a8, type stable_diffusion).")
            prompt = cls._make(hidden, characters, source, n, shots, audio, instruction, writer, seed, thinking, report)
        out_dir, name, counter, _, _ = folder_paths.get_save_image_path("modeljutsu/prompt", folder_paths.get_output_directory())
        path = os.path.join(out_dir, f"{name}_{counter:05}.txt")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(prompt)
        report.append(f"saved {os.path.relpath(path, folder_paths.get_output_directory())}")
        return prompt, [s["start_frame"] for s in shots[1:]], report
