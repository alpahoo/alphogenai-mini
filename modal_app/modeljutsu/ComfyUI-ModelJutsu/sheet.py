"""The prompt sheet: for people who write the prompt with ChatGPT, Claude or Gemini instead of the prompt maker.
Prompt maker off + an empty box -> one picture per page with every photo (and its <Picture N> name) and frames of every shot
(with the shot and the time), plus one text to copy: the rules (helper.txt) and this video's facts. Nothing else to collect."""
import math
import os

import numpy as np
import torch
from PIL import Image, ImageDraw, ImageFont

from .clip import FPS
from .prompting import fmt_time

PAGE = 2000                     # ChatGPT and Claude shrink a picture to about 1500-2000 px: text stays readable at this size
BG, INK, YELLOW, GREY = (18, 18, 18), (235, 235, 235), (255, 214, 0), (150, 150, 150)
HERE = os.path.dirname(os.path.abspath(__file__))


def _font(size):
    for name in ("arialbd.ttf", "Arial Bold.ttf", "DejaVuSans-Bold.ttf", "LiberationSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            pass
    try:
        return ImageFont.load_default(size=size)
    except TypeError:
        return ImageFont.load_default()


def _pil(img):
    return Image.fromarray((img[0].clamp(0, 1).cpu().numpy() * 255).astype(np.uint8))


def _fit(im, w, h):
    s = min(w / im.width, h / im.height)
    return im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)


def _tile(im, w, h, caption, cap, sub=None):
    """A picture fitted into w x h under a caption bar (yellow text on black)."""
    t = Image.new("RGB", (w, h + cap), BG)
    d = ImageDraw.Draw(t)
    d.rectangle([0, 0, w, cap], fill=(0, 0, 0))
    size = int(cap * 0.62)
    f = _font(size)
    while size > 12 and d.textlength(caption, font=f) > w - 16:
        size -= 1
        f = _font(size)
    d.text((10, (cap - size) / 2 - 1), caption, fill=YELLOW, font=f)
    p = _fit(im, w, h)
    t.paste(p, ((w - p.width) // 2, cap + (h - p.height) // 2))
    if sub:
        f2 = _font(int(cap * 0.5))
        d.text((10, cap + h - int(cap * 0.5) - 8), sub, fill=INK, font=f2, stroke_width=3, stroke_fill=(0, 0, 0))
    return t


def picture_names(characters):
    """-> ["<Picture 1> = Character 1", "<Picture 2> = Character 1, photo 2 of 2", ...] in the order H3 gets them"""
    out = []
    for c, numbers in characters["people"]:
        for k, n in enumerate(numbers, 1):
            out.append((n, c, f"<Picture {n}> = Character {c}" + (f", photo {k} of {len(numbers)}" if len(numbers) > 1 else "")))
    return out


def pages(characters, source, n, shots, frames):
    """frames: [(frame_index, shot)] -> list of [1,H,W,3] pages"""
    vid = _pil(source[0:1])
    aspect = vid.width / vid.height
    cols = 4 if aspect >= 1.3 else 5 if aspect >= 0.9 else 6
    gap, cap = 16, 44
    tw = (PAGE - gap * (cols + 1)) // cols
    th = round(tw / aspect)
    tiles = [_tile(_pil(source[k:k + 1]), tw, th, f"SHOT {s['index']}   {fmt_time(k / FPS)}", cap) for k, s in frames]

    # first page: the title, the photos with their names
    pics = picture_names(characters)
    ph = 420 if len(pics) <= 5 else 300
    pw = min(360, (PAGE - gap * (len(pics) + 1)) // max(1, len(pics)))
    photo_tiles = [_tile(_pil(characters["pictures"][num - 1]["image"]), pw, ph, f"<Picture {num}>", cap,
                         sub=f"Character {c}" + (f" ({k}/{len(nums)})" if len(nums) > 1 else ""))
                   for c, nums in characters["people"] for k, num in enumerate(nums, 1)]
    title_h, head = 64, 40

    out, i, page_no = [], 0, 0
    while i < len(tiles) or page_no == 0:
        y = gap
        top_h = title_h + head + ph + cap + gap * 2 if page_no == 0 else title_h
        rows = max(1, (PAGE - top_h - gap - head) // (th + cap + gap))
        take = tiles[i:i + rows * cols]
        used_rows = max(1, math.ceil(len(take) / cols)) if take else 0
        H = top_h + (head + used_rows * (th + cap + gap) if take else 0) + gap
        pg = Image.new("RGB", (PAGE, H), BG)
        d = ImageDraw.Draw(pg)
        d.text((gap, y), "MODEL JUTSU PROMPT SHEET" + (f"   (page {page_no + 1})" if page_no else ""), fill=INK, font=_font(44))
        y += title_h
        if page_no == 0:
            d.text((gap, y), "THE PHOTOS", fill=GREY, font=_font(30))
            y += head
            x = gap
            for t in photo_tiles:
                pg.paste(t, (x, y))
                x += t.width + gap
            y += ph + cap + gap * 2
        if take:
            first, last = frames[i][1]["index"], frames[i + len(take) - 1][1]["index"]
            d.text((gap, y), f"THE VIDEO: shot {first} to {last} of {len(shots)}", fill=GREY, font=_font(30))
            y += head
            for j, t in enumerate(take):
                pg.paste(t, (gap + (j % cols) * (tw + gap), y + (j // cols) * (th + cap + gap)))
        out.append(torch.from_numpy(np.asarray(pg).astype(np.float32) / 255.0)[None])
        i += len(take)
        page_no += 1
    return out


def facts(characters, n, shots, words, speech_note):
    lines = ["THIS VIDEO (measured by the workflow, use it exactly):",
             f"- Length: {n / FPS:.2f} seconds, 24 fps, {len(shots)} shot{'s' if len(shots) != 1 else ''}.",
             "- The photos (they are on the attached prompt sheet, each under its name):"]
    lines += [f"  {x}" for _, _, x in picture_names(characters)]
    lines += ["- The shots (the sheet shows frames of every shot, each marked with its shot and time):"]
    lines += [f"  [Shot {s['index']}] {fmt_time(s['start'])} to {fmt_time(s['end'])}" for s in shots]
    if words:
        body = [x for x in words.splitlines() if not x.startswith("(language")]
        lang = words.splitlines()[0] if words.startswith("(language") else ""
        lines += ["- What is said (heard by the workflow; a line can be a mistake if there is only noise or music) " + lang + ":"]
        lines += [f"  {x}" for x in body]
    else:
        lines += ["- What is said: " + speech_note]
    return "\n".join(lines)


def copy_text(characters, n, shots, words, speech_note):
    rules = open(os.path.join(HERE, "helper.txt"), encoding="utf-8").read().strip()
    return (rules + "\n\n" + facts(characters, n, shots, words, speech_note) + "\n\n" +
            "MY WISH (who replaces whom, and anything else I want):\n")
