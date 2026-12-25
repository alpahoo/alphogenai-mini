"""Model Jutsu Far Faces (optional): H3 smears a face that is small in the frame, whatever the steps or the model size
(at 1344x768: ~110 px tall is damaged, ~190 px is close, ~300 px is right). So each small face of a swapped person is
followed, cut out large, redrawn by H3 from what is already there plus the person's photo, and only the face goes back.
A clip without small faces passes straight through. Method as in ComfyUI-H3-FaceRefine (MIT) and H3 Face Fix.
"""
import re

import numpy as np
import torch
import torch.nn.functional as F

import comfy.model_management as mm
import comfy.nested_tensor
import comfy.sample
import comfy.samplers
import comfy.utils

from . import faces as identity
from .clip import free

FPS = 24
FULL, NONE = 110, 190         # face height in pixels: redrawn completely up to FULL, not at all from NONE
CROP = 2.5                    # the crop is 2.5 faces wide; redrawn at 768x768 the face is ~300 px
STEP = 3                      # a face is looked for on every 3rd frame
CHUNK, JOIN = 124, 12         # frames redrawn at once (H3 length 17k+5) and how many of them two parts share
STEPS, STRENGTH = 8, 0.4
SAME_AS_SOURCE = 0.35         # a face still like the source's face at that place belongs to somebody who was kept


def _u8(x):
    return (x.clamp(0, 1) * 255).round().to(torch.uint8).cpu().numpy()


def _follow(found, w, h):
    """found: {frame: [face, ...]} of one shot -> [[(frame, face), ...] per person], linked by place."""
    tracks = []
    for f in sorted(found):
        free = list(range(len(found[f])))
        for t in sorted(tracks, key=lambda t: -t[-1][0]):
            last_f, last = t[-1]
            gap = (f - last_f) / STEP
            near = [(((found[f][i][0] - last[0]) * w) ** 2 + ((found[f][i][1] - last[1]) * h) ** 2, i) for i in free]
            near = [x for x in near if x[0] ** 0.5 < last[2] * w * min(1.5 * gap, 6)]
            if near:
                i = min(near)[1]
                t.append((f, found[f][i]))
                free.remove(i)
        tracks += [[(f, found[f][i])] for i in free]
    return tracks


def _smooth(x, win):
    win = min(win, 2 * len(x) - 1) | 1
    if win < 3:
        return x
    r = win // 2
    k = np.exp(-np.arange(-r, r + 1) ** 2 / (2 * (win / 6) ** 2))
    return np.convolve(np.pad(x, r, mode="edge"), k / k.sum(), mode="valid")


def plan(frames, source, cuts, people, log, nobody=()):
    """-> [dict(person, a, b, crop [T,3] = centre x, centre y, half size, face [T,4] = centre x, centre y, width, height,
    weight [T])] in pixels, frame a..b-1"""
    n, h, w = frames.shape[:3]
    try:
        app = identity.face_app()
    except Exception as e:                      # its face model could not be downloaded
        raise RuntimeError(f"Small Faces is on, but {e}. Or turn Small Faces off (Ctrl+B).") from None
    pics = {}
    for d in people:
        pics.setdefault(d["person"], []).append(_u8(d["image"][0]))
    ids = {p: identity.picture_identity(app, ims) for p, ims in pics.items()}
    ids = {p: e for p, e in ids.items() if e is not None}
    if not ids:
        log.append("no face found in the pictures: nothing redrawn")
        return []
    jobs = []
    edges = [0] + sorted(c for c in cuts if 0 < c < n) + [n]
    for a, b in zip(edges, edges[1:]):
        if any(t0 - 0.05 <= (a + b) / 2 / FPS <= t1 + 0.05 for t0, t1 in nobody):
            log.append(f"{a / FPS:.2f}-{b / FPS:.2f} s: nobody to swap, faces left as they are")
            continue        # a shot with nobody to swap: its faces are all kept people (made again by "redraw every shot", so they
            #                 can look less like the source than SAME_AS_SOURCE; a far one would become a character) (22 Dec)
        found = {f: identity.faces(app, _u8(frames[f])) for f in range(a, b, STEP)}
        mine = {}
        for t in _follow(found, w, h):
            if len(t) < 3:
                continue
            size = np.median([(x[4][3] - x[4][1]) * h for _, x in t])
            if size >= NONE:
                continue
            e = np.mean([x[3] for _, x in t], 0)
            sims = {p: float(e @ q) for p, q in ids.items()}
            p = max(sims, key=sims.get)
            kept = []
            for f, x in t[::max(1, len(t) // 6)]:                          # the face of somebody who was not replaced?
                s = [s for s in identity.faces(app, _u8(source[f])) if abs(s[0] - x[0]) < x[2] and abs(s[1] - x[1]) < 2 * x[2]]
                if s:
                    kept.append(float(x[3] @ s[0][3]))
            like = float(np.median(kept)) if kept else 0.0
            log.append(f"{a / FPS:.2f}-{b / FPS:.2f} s: face {size:.0f} px tall, like Person {p} {sims[p]:.2f}, like the source {like:.2f}"
                       + (" -> kept as it is" if like > SAME_AS_SOURCE else ""))
            if like <= SAME_AS_SOURCE:
                mine.setdefault(p, []).extend(t)
        for p, t in mine.items():
            t = sorted(t, key=lambda x: x[0])
            at = np.array([f for f, _ in t], float)
            box = np.array([x[4] for _, x in t]) * [w, h, w, h]
            a0, b0 = int(max(a, at[0] - STEP)), int(min(b, at[-1] + STEP + 1))
            T = np.arange(a0, b0)
            cx, cy, fw, fh = (np.interp(T, at, v) for v in ((box[:, 0] + box[:, 2]) / 2, (box[:, 1] + box[:, 3]) / 2,
                                                            box[:, 2] - box[:, 0], box[:, 3] - box[:, 1]))
            away = np.abs(T[:, None] - at[None]).min(1)                    # frames since a face was seen (turned away)
            weight = np.clip(1.5 - away / (2 * STEP), 0, 1) * np.clip((NONE - fh) / (NONE - FULL), 0, 1)
            half = _smooth(np.maximum(fw, fh), 51) * CROP / 2
            jobs.append(dict(person=p, a=a0, b=b0, weight=_smooth(weight, 7),
                             crop=np.stack([_smooth(cx, 11), _smooth(cy, 11), half], 1), face=np.stack([cx, cy, fw, fh], 1)))
    return jobs


def _warp(img, crop, canvas=768, back=None):
    """Cut the square out of the frames as canvas x canvas (back=None), or put it back into frames of size back=(h, w). One exact resample."""
    c = torch.as_tensor(crop, dtype=torch.float32, device=img.device)
    th = torch.zeros(len(c), 2, 3, device=img.device)
    h, w = back or img.shape[1:3]
    if back is None:
        th[:, 0, 0], th[:, 1, 1] = 2 * c[:, 2] / w, 2 * c[:, 2] / h
        th[:, 0, 2], th[:, 1, 2] = 2 * c[:, 0] / w - 1, 2 * c[:, 1] / h - 1
        size = (canvas, canvas)
    else:
        th[:, 0, 0], th[:, 1, 1] = w / (2 * c[:, 2]), h / (2 * c[:, 2])
        th[:, 0, 2], th[:, 1, 2] = (w / 2 - c[:, 0]) / c[:, 2], (h / 2 - c[:, 1]) / c[:, 2]
        size = (h, w)
    x = img.movedim(-1, 1).float()
    g = F.affine_grid(th, (len(c), x.shape[1], *size), align_corners=False)
    return F.grid_sample(x, g, mode="bicubic" if back is None else "bilinear", padding_mode="border",
                         align_corners=False).clamp(0, 1).movedim(1, -1)


def words(prompt, number):
    """What H3 is told. The person's own line from the clip's prompt (the one with picture `number`), so kept glasses stay."""
    line = next((x for x in (prompt or "").splitlines() if x.startswith("<Subject ") and f"<Picture {number}>" in x), "")
    line = re.split(r"[.] (?:She|He|They) (?:wear|keep)|<Subject [0-9]+> replaces", line)[0].split(">, ", 1)
    looks = re.sub(r"<[^>]+>", "", line[1]).strip(" .") if len(line) > 1 else ""
    return (f"""subject_definitions:
<Subject 1> is the person from <Picture 1>{", " + looks if looks else ""}. <Subject 1> replaces the person in <Video 1>.
<Video 1> is the source video. It provides the exact expression, gaze, lip movement, head movement and timing.

summary:
[video editing + reference generation] A close view of <Subject 1>'s face.

retention_analysis:
<Subject 1> (appears in Shot 1): fully_preserved - the face from <Picture 1> in every frame.
<Video 1>: partially_preserved - preserve every expression, gaze and lip movement; do not preserve the replaced person's face.

detailed_description:
Photorealistic, natural skin, sharp eyes, natural light. [Shot 1] A close view that follows <Subject 1>'s head. The face is clear and detailed, with natural eyes, nose and mouth, and moves exactly like the face in <Video 1>.

overall_soundscape:
The person's voice and the place around them.

non_diegetic_music:
N/A""")


def redraw(crops, guide, pictures, text, sound, model, clip, vae, audio_vae, seed, steps=STEPS, strength=STRENGTH):
    """crops: the faces, guide: the same crops of the original (expression, lips). [T,768,768,3], T = 17k+5 -> redrawn"""
    from comfy_extras.nodes_custom_sampler import BasicScheduler, Guider_Basic, Noise_RandomNoise
    from comfy_extras.nodes_minimax_h3 import MiniMaxH3AddGuide, MiniMaxH3ReferenceToVideo
    free()
    res = MiniMaxH3ReferenceToVideo.execute(
        clip=clip, prompt=text, width=crops.shape[2], height=crops.shape[1], length=len(crops), vae=vae, audio_vae=audio_vae,
        ref_images={f"ref_image_{i}": p for i, p in enumerate(pictures)},
        ref_videos={"ref_video_0": guide})
    cond, latent = getattr(res, "result", res)[:2]
    if sound is not None:
        cond = getattr(MiniMaxH3AddGuide.execute(cond, latent, 0, audio_vae=audio_vae, audio=sound), "result")[0]
    parts = list(latent["samples"].unbind())
    z = vae.encode(crops)
    if z.shape != parts[0].shape:
        raise ValueError(f"far faces: latent {tuple(z.shape)} instead of {tuple(parts[0].shape)}")
    parts[0] = z.to(parts[0])
    latent = {"samples": comfy.nested_tensor.NestedTensor(tuple(parts))}
    free()
    sigmas = getattr(BasicScheduler.execute(model, "simple", steps, strength), "result")[0]
    guider = Guider_Basic(model)
    guider.set_conds(cond)
    out = guider.sample(Noise_RandomNoise(seed).generate_noise(latent), latent["samples"], comfy.samplers.sampler_object("er_sde"),
                        sigmas, disable_pbar=not comfy.utils.PROGRESS_BAR_ENABLED, seed=seed)
    free()
    img = vae.decode(out.unbind()[0])
    return img.reshape(-1, *img.shape[-3:])[:len(crops)]


def parts_of(a, b):
    """[(start, frames)]: H3 lengths that cover a..b, each sharing JOIN frames with the one before"""
    out = []
    while True:
        out.append((a, min(CHUNK, b - a)))
        if a + CHUNK >= b:
            return out
        a = a + CHUNK - JOIN if b - (a + CHUNK - JOIN) >= 39 else b - 39    # the last part is at least 39 frames


def run(frames, source, cuts, characters, prompt, audio, model, clip, vae, audio_vae, seed=22, steps=STEPS, strength=STRENGTH, size_px=768):
    log = []
    from .prompting import original_shots
    jobs = plan(frames, source, cuts, characters["pictures"], log, original_shots(prompt))
    if not jobs:
        log.append("no small faces of swapped people: nothing redrawn")
        return frames, log
    out, dev = frames.clone(), mm.get_torch_device()
    h, w = frames.shape[1:3]
    people = [dict(d) for d in characters["pictures"]]
    if {j["person"] for j in jobs} - {d["person"] for d in people if "head" in d}:         # big face is off: this node always needs it
        identity.head_pictures(people)
    heads = {p: next((d["head"] for d in people if d["person"] == p and "head" in d), None) for p in {j["person"] for j in jobs}}
    for j in jobs:
        done = None
        for a, size in parts_of(j["a"], j["b"]):
            need = 5 + 17 * max(0, -(-(size - 5) // 17))
            idx = np.clip(np.arange(a, a + need), j["a"], a + size - 1)                # too short: the last frame is held
            k = idx - j["a"]
            crops = torch.cat([_warp(frames[idx[i:i + 16]].to(dev), j["crop"][k[i:i + 16]], size_px).cpu() for i in range(0, need, 16)])
            sound = None
            if audio is not None:
                r = int(audio["sample_rate"])
                sound = {"sample_rate": r, "waveform": audio["waveform"][..., round(a / FPS * r):round((a + size) / FPS * r)]}
                if sound["waveform"].shape[-1] < r // 4:
                    sound = None
            k2 = j["crop"][k] * (source.shape[2] / w)
            guide = torch.cat([_warp(source[idx[i:i + 16]].to(dev), k2[i:i + 16], size_px).cpu() for i in range(0, need, 16)])
            number = next(i for i, d in enumerate(characters["pictures"], 1) if d["person"] == j["person"])
            new = redraw(crops, guide, [heads[j["person"]]], words(prompt, number), sound,
                         model, clip, vae, audio_vae, seed, steps, strength)
            for i in range(0, size, 8):
                q = np.arange(a + i, min(a + size, a + i + 8))
                qk = q - j["a"]
                back = _warp(new[q - a].to(dev), j["crop"][qk], back=(h, w))
                base = frames[q].to(dev).float()
                fx, fy, fw, fh = (torch.as_tensor(v, dtype=torch.float32, device=dev)[:, None, None] for v in j["face"][qk].T)
                yy, xx = torch.arange(h, device=dev)[None, :, None], torch.arange(w, device=dev)[None, None]
                d = (((xx - fx) / (fw * 0.62)) ** 2 + ((yy - fy) / (fh * 0.62)) ** 2) ** 0.5      # 1 = just outside the face
                m = 1 - ((d - 1) / 0.45).clamp(0, 1)
                m = (m * m * (3 - 2 * m))[..., None]
                # the same light as the frame around it
                s = m.sum((1, 2), keepdim=True).clamp_min(1e-6)
                mb, mn = (base * m).sum((1, 2), keepdim=True) / s, (back * m).sum((1, 2), keepdim=True) / s
                sb, sn = (((base - mb) ** 2 * m).sum((1, 2), keepdim=True) / s).sqrt(), (((back - mn) ** 2 * m).sum((1, 2), keepdim=True) / s).sqrt()
                back = ((back - mn) * (sb / sn.clamp_min(1e-4)).clamp(0.8, 1.25) + mb).clamp(0, 1)
                wt = torch.as_tensor(j["weight"][qk], dtype=torch.float32, device=dev)[:, None, None, None]
                now = base + (back - base) * m * wt
                old = out[q].to(dev).float()                                   # two parts share a few frames: fade over
                join = np.where(q < (done or 0), np.clip((q - a + 1) / (JOIN + 1), 0, 1), 1.0)
                out[q] = (old + (now - old) * torch.as_tensor(join, dtype=torch.float32, device=dev)[:, None, None, None]).cpu()
            done = a + size
        log.append(f"Person {j['person']}: face redrawn {j['a'] / FPS:.2f}-{j['b'] / FPS:.2f} s")
    return out, log
