"""The Model Jutsu nodes. H3 makes the clip in pieces of up to 5 seconds, each continuing from the last
frames of the one before. Every finished piece is kept on disk: a stopped run goes on where it was, and after a change to one
shot only that piece and the ones that continue from it are made again."""
import hashlib
import json
import logging
import os
import re
import subprocess
import time

import numpy as np
import torch

import comfy.model_management as mm
import comfy.samplers
import comfy.utils
import folder_paths
from comfy_api.latest import io, ui

from . import clip as clips
from . import far_faces, pieces, repair
from .prompting import fmt_time
from .clip import FPS, Clip, Frames, free, hold, longer, sound
from .prompting import absent_people, add_heads, cast_in, faceless, not_here, on_arrival, original_shots, own_face, own_skin, window_prompt, without
from .writer import CATEGORY, MAX_PICTURES, NOT_CONNECTED, Characters, ModelJutsuCharacters, Writer, check_names

Plan = io.Custom("MODELJUTSU_PLAN")
KEEP_DAYS = 2                          # finished pieces are kept this long


def _r(x):
    return getattr(x, "result", x)


def h3_model(model):
    """The settings the turbo LoRA needs, and the fast attention (30 Oct: same picture)."""
    from comfy_extras.nodes_minimax_h3 import MiniMaxH3SigmaShift
    from comfy_extras.nodes_model_advanced import ModelAttentionBackend
    return _r(ModelAttentionBackend.execute(_r(MiniMaxH3SigmaShift.execute(model, 12.0, 3.0))[0], "comfy kitchen attention"))[0]


def with_room(model):
    """H3 needs more working memory than ComfyUI plans for: keep that much of the card free while it samples."""
    from comfy.patcher_extension import WrappersMP
    out, native = model.clone(), model.get_model_object("memory_required")
    room = min(17.0, mm.get_total_memory(mm.get_torch_device()) / 2**30 * 0.72) * 2**30

    def scoped(executor, *args, **kwargs):
        base = out.model
        before = base.memory_required
        base.memory_required = lambda input_shape, cond_shapes=None: max(native(input_shape, cond_shapes or {}), room)
        try:
            return executor(*args, **kwargs)
        finally:
            base.memory_required = before
    out.add_wrapper(WrappersMP.OUTER_SAMPLE, scoped)
    return out


class ModelJutsuPlan(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ModelJutsuPlan", display_name="Model Jutsu Prompt Maker", category=CATEGORY,
            description="Turns one simple sentence into the full prompt for H3. Turn it off to use your own full prompt.",
            inputs=[
                io.Video.Input("video", tooltip="Any clip, any number of cuts, up to 2 and a half minutes."),
                Characters.Input("characters"),
                io.Clip.Input("writer", optional=True, lazy=True,
                              tooltip="The vision model that writes the prompt, from Load CLIP (type stable_diffusion). Not loaded when prompt maker is off."),
                io.Boolean.Input("prompt_maker", display_name="prompt maker", default=True, label_on="on", label_off="off",
                                 tooltip="on = write one simple sentence, and the full prompt is written for you. off = your own full prompt is used."),
                io.String.Input("text", multiline=True, default="", placeholder="Write it simply.\nFor example: The man is Character 1.",
                                tooltip="Prompt maker on: one simple sentence. Off: your own full prompt. The box remembers both."),
                io.Combo.Input("size", options=list(clips.PIXELS), default="768", tooltip="768 = best. 480 is a quick look; H3 is less exact there."),
                io.Float.Input("seconds", default=0.0, min=0.0, max=149.0, step=0.1, tooltip="0 = the whole clip."),
            ],
            outputs=[Plan.Output(display_name="plan"), io.String.Output(display_name="prompt")],
            hidden=[io.Hidden.prompt, io.Hidden.unique_id])

    @classmethod
    def check_lazy_status(cls, prompt_maker=True, writer=NOT_CONNECTED, **kwargs):
        return ["writer"] if prompt_maker and writer is None else []

    @classmethod
    def execute(cls, video, characters, prompt_maker, text, size, seconds, writer=NOT_CONNECTED) -> io.NodeOutput:
        sentence = check_names(text, characters["people"]) if prompt_maker else ""
        src = clips.read(video, size, seconds)
        if not prompt_maker and not text.strip():               # the prompt sheet, for writing the prompt with ChatGPT or Claude
            return cls.prompt_sheet(src, characters)
        prompt, cuts, report = Writer.write(cls.hidden, characters=characters, source=src.frames, audio=src.audio,
                                           instruction=sentence, own_prompt="" if prompt_maker else text, writer=writer)
        if len(src.frames) >= clips.MAX_FRAMES:
            report.insert(0, "ONLY THE FIRST 2 MINUTES 29 SECONDS ARE USED: that is the longest clip.")
        if characters.get("big_face_off"):
            report.insert(0, characters["big_face_off"])
        return io.NodeOutput({"source": src, "prompt": prompt, "characters": characters, "cuts": cuts}, prompt,
                             ui=ui.PreviewText("\n".join(report) + "\n\n" + prompt))

    @classmethod
    def prompt_sheet(cls, src, characters):
        """Pictures of every photo (with its <Picture N> name) and of every shot (with its time), and one text to copy:
        the rules and this video's facts. The swap waits (blocked, no error) until a prompt is in the box."""
        from comfy_execution.graph_utils import ExecutionBlocker
        from . import sheet
        from .writer import find_shots, shot_frames, transcribe
        n = len(src.frames)
        shots = find_shots(src.frames, n, 0.20)
        words, note = "", "the video has no sound."
        if src.audio is not None:
            try:
                words = transcribe(src.audio, "large-v3", "")
                note = "nothing (no words heard)."
            except FileNotFoundError:
                note = ("not measured (faster-whisper is not installed). If somebody talks or sings, MY WISH says what they say "
                        "and roughly when.")
            except Exception:                                   # it could not run
                note = "not measured. If somebody talks or sings, MY WISH says what they say and roughly when."
        pics = sheet.pages(characters, src.frames, n, shots, shot_frames(src.frames, n, shots))
        saved = [r for p in pics for r in ui.ImageSaveHelper.save_images(p, "modeljutsu/prompt sheet", io.FolderType.output, cls)]
        text = sheet.copy_text(characters, n, shots, words, note)
        note = "Only the first 2 minutes 29 seconds are used: that is the longest clip." if n >= clips.MAX_FRAMES else ""
        return io.NodeOutput(ExecutionBlocker(None), ExecutionBlocker(None), ui={"images": saved, "text": [text], "sheet": [note]})


def _key(*parts):
    h = hashlib.sha1()
    for p in parts:
        h.update(p.cpu().contiguous().numpy() if isinstance(p, torch.Tensor) else json.dumps(p, sort_keys=True, default=str).encode())
    return h.hexdigest()[:20]


def _models_key(prompt, node_id):
    """The loaders and settings above this node's model inputs, as they are in the workflow."""
    seen, todo = {}, [v for k, v in prompt[node_id]["inputs"].items() if k != "plan"]
    while todo:
        v = todo.pop()
        if isinstance(v, list) and len(v) == 2 and str(v[0]) in prompt and v[0] not in seen:
            n = prompt[str(v[0])]
            seen[v[0]] = [n["class_type"], n["inputs"]]
            todo += list(n["inputs"].values())
    return _key(sorted(json.dumps(x, sort_keys=True) for x in seen.values()))


def _write(path, frames):
    t, h, w = frames.shape[:3]
    if clips.ffmpeg() is None:
        clips.av_write(path + ".part", frames.numpy())
        os.replace(path + ".part", path)
        return
    subprocess.run([clips.ffmpeg(), "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(FPS), "-i", "-",
                    "-c:v", "libx264rgb", "-qp", "0", "-preset", "ultrafast", "-f", "matroska", path + ".part"],
                   input=frames.numpy().tobytes(), check=True)
    os.replace(path + ".part", path)


def _read(path, count, h, w):
    if clips.ffmpeg() is None:
        got = list(clips.av_frames(path, [], count + 1))
        if len(got) != count or got[0].shape != (h, w, 3):
            return None
        return torch.from_numpy(np.stack(got))
    raw = subprocess.run([clips.ffmpeg(), "-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True).stdout
    if len(raw) != count * h * w * 3:
        return None
    return torch.frombuffer(bytearray(raw), dtype=torch.uint8).reshape(count, h, w, 3)


class ModelJutsuSwap(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ModelJutsuSwap", display_name="Model Jutsu Swap", category=CATEGORY,
            description="Makes the swapped clip, piece by piece. A stopped run goes on where it was.",
            inputs=[Plan.Input("plan"),
                    io.Model.Input("model", tooltip="MiniMax H3 ref2va with the turbo and the Character Swap LoRA."),
                    io.Clip.Input("clip", tooltip="The H3 text encoder."),
                    io.Vae.Input("vae", tooltip="H3 video VAE."),
                    io.Vae.Input("audio_vae", tooltip="H3 audio VAE."),
                    io.Int.Input("steps", default=8, min=1, max=50, advanced=True, tooltip="8 for the 8-step turbo LoRA."),
                    io.Int.Input("seed", default=22, min=0, max=2**32 - 1, advanced=True),
                    io.Boolean.Input("redraw_every_shot", display_name="redraw every shot", default=False, label_on="on", label_off="off", optional=True,
                                     tooltip="Off: shots with nobody to swap stay the original video (faster). "
                                             "On: every shot is made again, so a small input video looks as sharp everywhere."),
                    io.Boolean.Input("single_take", display_name="single take", default=False, label_on="on", label_off="off", optional=True,
                                     tooltip="On: a clip of up to 10 s without cuts is made in one go instead of 5 s pieces (needs much VRAM).")],
            outputs=[io.Video.Output(display_name="video")],
            hidden=[io.Hidden.prompt, io.Hidden.unique_id])

    @classmethod
    def execute(cls, plan, model, clip, vae, audio_vae, steps, seed, redraw_every_shot=False, single_take=False) -> io.NodeOutput:
        source, audio = plan["source"].frames, plan["source"].audio
        n, h, w = source.shape[:3]
        todo = (pieces.single(n, plan["cuts"]) if single_take else None) or pieces.plan(n, plan["cuts"])
        folder = os.path.join(folder_paths.get_user_directory(), "modeljutsu_pieces")
        os.makedirs(folder, exist_ok=True)
        for f in os.listdir(folder):
            if time.time() - os.path.getmtime(os.path.join(folder, f)) > KEEP_DAYS * 86400:
                os.remove(os.path.join(folder, f))
        settings = _key(_models_key(cls.hidden.prompt, cls.hidden.unique_id), steps, seed, [h, w])
        made, done, before, spent = Frames(torch.zeros((n, h, w, 3), dtype=torch.uint8)), 0, "", []
        log, ready = [f"{n} frames, {len(todo)} piece(s)"], None
        same = torch.zeros(n, dtype=torch.bool)                # frames of shots with nobody to swap: the original video
        nobody = torch.zeros(n, dtype=torch.bool)              # frames of shots with nobody to swap
        for a, b in original_shots(plan["prompt"]):
            nobody[round(a * FPS):round(min(b, n / FPS) * FPS)] = True
            log.append(f"{a:.2f}-{min(b, n / FPS):.2f} s: nobody to swap, " + ("made again" if redraw_every_shot else "stays the original video"))
        if not redraw_every_shot:
            same = nobody


        def make(p, a, b, after):
            """Frames a..b-1 of piece p, from disk if they were made before -> (frames, key, seconds it took or None)"""
            nonlocal ready
            text, images, video = cls._look(plan, p)
            start, size, guide = p["start"], p["size"], p["guide"]
            key = _key(settings, text, [start, p["end"], size, guide] + [p[x] for x in ("lead",) if x in p], after if guide else "", *images, source.data[start:min(n, start + size)])
            path = os.path.join(folder, key + ".mkv")
            part = _read(path, b - a, h, w) if os.path.exists(path) else None
            if part is not None:
                return part, key, None
            t0 = time.time()
            if ready is None:
                ready = h3_model(model)
            frames = cls._make(ready, clip, vae, audio_vae, p, text, images, video, made, audio, steps, seed)
            part = (frames[a - start:b - start].clamp(0, 1) * 255).round().to(torch.uint8).cpu()
            del frames
            _write(path, part)
            return part, key, time.time() - t0

        for k, p in enumerate(todo):
            p = cls._lead(plan, p)
            if redraw_every_shot and nobody[p["first"]:p["end"]].all():
                # made again on its own: frames of the shot before would bring a photo (and its person) into this shot (22 Dec)
                p = {k: v for k, v in dict(p, start=p["first"], guide=0, nobody=True).items() if k not in ("lead", "who")}
            end = p["end"]
            if same[done:end].all():
                made.data[done:end], done, before = source.data[done:end], end, "original"
                continue
            left = f", about {sum(spent) / len(spent) * (len(todo) - k) / 60:.0f} min left" if spent else ""
            cls._say(f"piece {k + 1} of {len(todo)}{left}")
            part, before, took = make(p, done, end, before)
            if took is None:
                log.append(f"piece {k + 1}: {done / FPS:.2f}-{end / FPS:.2f} s, already made")
            else:
                spent.append(took)
                log.append(f"piece {k + 1}: {done / FPS:.2f}-{end / FPS:.2f} s, made in {took:.0f} s")
            logging.info(f"Model Jutsu {log[-1]} | {done} {end} | {os.path.join(folder, before + '.mkv')}")
            keep = same[done:end]
            part[keep] = source.data[done:end][keep]
            made.data[done:end] = part
            done = end
        if done != n:
            raise ValueError(f"the pieces cover {done} of {n} frames")
        cuts = [c for c in plan["cuts"] if 0 < c < n]
        made_l, source_l = repair.layout(made, n), repair.layout(source, n)
        for a, c in repair.long_runs(made_l, source_l, cuts, n):
            cls._say(f"{c - a} wrong frames before a cut: making them again")
            p = {"start": a - repair.LEAD, "guide": repair.LEAD, "size": pieces.SIZES[0], "first": a, "end": c}
            part, key, took = make(p, a, c, _key(made.data[a - repair.LEAD:a]))
            new = repair.same_light(part.float() / 255, made[a - 1], source[a], source[a - 1])
            tried = made_l.copy()
            tried[a:c] = repair.layout(new)
            good = not any(a <= i < c for i in repair.find_bad(tried, source_l, cuts, n)) and not any(
                repair.jumps(tried, source_l, i) for i in range(a, c))
            if good:
                made[slice(a, c)], made_l = new, tried
            log.append(f"{c - a} wrong frames before the cut at {c / FPS:.2f} s: " + ("made again" if good else "made again, but still wrong")
                       + ("" if took is None else f" in {took:.0f} s"))
            logging.info(f"Model Jutsu {log[-1]} | {a} {c} | {os.path.join(folder, key + '.mkv')}")
        _, lines = repair.repair(made, source, cuts, n)
        return io.NodeOutput(Clip(made, audio), ui=ui.PreviewText("\n".join(log + lines)))

    @classmethod
    def _say(cls, text):
        from server import PromptServer
        PromptServer.instance.send_progress_text(text, cls.hidden.unique_id)

    @staticmethod
    def _lead(plan, p):
        """Every piece begins with finished frames of somebody who is in it. Where a new shot follows one with other people, they come
        from the last earlier shot that shows them (p["lead"] = their first frame): without them H3 left a man who looks a bit like
        his replacement as he was (4 Dec, drama)."""
        if not p["guide"] or p["first"] not in plan["cuts"]:
            return p
        text, long = plan["prompt"], p["first"] - p["start"]
        now = set(cast_in(text, p["first"] / FPS, p["end"] / FPS)[1])
        if not now or now & set(cast_in(text, p["start"] / FPS, p["first"] / FPS)[1]):
            return p
        edges = [0] + [c for c in plan["cuts"] if c <= p["first"]]
        best = max((len(now & set(cast_in(text, (c - long) / FPS, c / FPS)[1])), c) for c in edges[1:])
        if not best[0] or best[1] - long < max(x for x in edges if x < best[1]):
            return dict(p, start=p["first"], guide=0)          # not seen before: the new shot begins on its own
        return dict(p, lead=best[1] - long, who=sorted(now & set(cast_in(text, (best[1] - long) / FPS, best[1] / FPS)[1])))

    @staticmethod
    def _look(plan, p):
        """What H3 is told and shown for one piece: only the people in it, their photos and a large head of each."""
        start, stop, n = p["start"], p["start"] + p["size"], len(plan["source"].frames)
        lead = p.get("lead")
        text = window_prompt(plan["prompt"], start / FPS, stop / FPS, p["end"] / FPS, p["first"] / FPS, None if lead is None else
                             f"The end of an earlier shot with {' and '.join(f'<Subject {k}>' for k in p['who'])}, finished already.")
        people = plan["characters"]["pictures"]
        absent = (cast_in(plan["prompt"], p["first"] / FPS, p["end"] / FPS)[0] if p.get("nobody")     # nobody to swap: no photo at all
                  else absent_people(plan["prompt"], p["first"] / FPS, p["end"] / FPS)) + not_here(text)
        if absent:
            text, used = without(text, absent)
            people = [people[i - 1] for i in used]
        text = on_arrival(own_skin(own_face(text)))
        images = [d["image"] for d in people]
        away = {int(i) for x in text.splitlines() for k in faceless(text) if x.startswith(f"<Subject {k}> is ")
                for i in re.findall(r"<Picture (\d+)>", x)}           # no close-up of a face that is not seen
        heads = [(i, d["head"]) for i, d in enumerate(people, 1) if "head" in d and i not in away][:MAX_PICTURES - len(images)]
        text = add_heads(text, [i for i, _ in heads], len(images) + 1)
        last = p["end"] if p["end"] in plan["cuts"] else min(n, stop)          # never the next scene
        shot = last - max([x for x in plan["cuts"] if x < last], default=0)

        def video():
            x = plan["source"].frames
            x = x[start:last] if lead is None else torch.cat((x[lead:lead + p["first"] - start], x[p["first"]:last]))
            return longer(x, p["size"], shot)
        return text, images + [x for _, x in heads], video

    @staticmethod
    def _make(model, clip, vae, audio_vae, p, text, images, video, made, audio, steps, seed):
        from comfy_extras.nodes_custom_sampler import BasicScheduler, CFGGuider, Noise_RandomNoise, SamplerCustomAdvanced
        from comfy_extras.nodes_minimax_h3 import MiniMaxH3AddGuide, MiniMaxH3ReferenceToVideo
        start, size, (h, w) = p["start"], p["size"], made.shape[1:3]
        video, heard, lead = video(), sound(audio, start, start + size), p.get("lead", start)
        if lead != start:
            parts = sound(audio, lead, lead + p["first"] - start), sound(audio, p["first"], start + size)
            heard = {**heard, "waveform": torch.cat([x["waveform"] for x in parts], -1)}
        free()
        cond, latent = _r(MiniMaxH3ReferenceToVideo.execute(
            clip=clip, prompt=text, width=w, height=h, length=size, vae=vae, audio_vae=audio_vae,
            ref_images={f"ref_image_{i}": x for i, x in enumerate(images)}, ref_videos={"ref_video_0": video},
            ref_audios={"ref_audio_0": heard}))[:2]
        del video
        if p["guide"]:                                         # go on from the last finished frames
            cond = _r(MiniMaxH3AddGuide.execute(cond, latent, 0, vae=vae, image=made[lead:lead + p["guide"]]))[0]
        cond = _r(MiniMaxH3AddGuide.execute(cond, latent, 0, audio_vae=audio_vae, audio=heard))[0]
        sigmas = _r(BasicScheduler.execute(model, "normal", steps, 1.0))[0]
        free()
        guider = _r(CFGGuider.execute(with_room(model), cond, cond, 1.0))[0]
        out = _r(SamplerCustomAdvanced.execute(Noise_RandomNoise(seed), guider, comfy.samplers.sampler_object("er_sde"), sigmas, latent))[0]
        free()
        x = vae.decode(out["samples"].unbind()[0])
        return hold(x.reshape(-1, *x.shape[-3:]), size)


class ModelJutsuSmallFaces(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ModelJutsuSmallFaces", display_name="Model Jutsu Small Faces (optional)", category=CATEGORY,
            description="For wide shots. H3 smears faces that are small in the frame: this redraws only those, large, from the photo, "
                        "and puts them back. A clip without small faces passes straight through. Ctrl+B leaves it out.",
            inputs=[io.Video.Input("video", tooltip="Model Jutsu Swap: video."), Plan.Input("plan"), io.Model.Input("model"),
                    io.Clip.Input("clip"), io.Vae.Input("vae"), io.Vae.Input("audio_vae"),
                    io.Combo.Input("size", options=["768", "512"], default="768", advanced=True, tooltip="512 is faster and needs less VRAM.")],
            outputs=[io.Video.Output(display_name="video")])

    @classmethod
    def execute(cls, video, plan, model, clip, vae, audio_vae, size) -> io.NodeOutput:
        t0, src = time.time(), plan["source"]
        if not isinstance(video, Clip):
            raise ValueError("Connect Model Jutsu Swap's video.")
        out, log = far_faces.run(video.frames, src.frames, plan.get("cuts", []), plan["characters"], plan["prompt"], src.audio,
                                 h3_model(model), clip, vae, audio_vae, size_px=int(size))
        log.append(f"{time.time() - t0:.0f} s")
        logging.info("Model Jutsu Small Faces: " + " | ".join(log))
        return io.NodeOutput(Clip(out, src.audio), ui=ui.PreviewText("\n".join(log)))


NODES = [ModelJutsuCharacters, ModelJutsuPlan, ModelJutsuSwap, ModelJutsuSmallFaces]
