"""Model Jutsu light: finds shots where coloured light falls on the faces (a blue club, a pink stage), by measuring the faces.

Why: told that somebody has "light brown skin", H3 kept that colour under blue club light, and the new person looked pasted in (19 Dec,
selfie clip). Measured on 32 clips: faces in normal light, warm lamps and sunsets included, have a hue of 0-28 (or almost no colour);
blue light gave hue 230 with saturation 0.79, pink light hue 335 with 0.65."""
import colorsys

import numpy as np

from . import faces as identity

NAMES = ((75, "yellow-green"), (165, "green"), (195, "cyan"), (255, "blue"), (290, "purple"), (342, "pink"))


def colour(rgb):
    """The middle of a face, 0-1 rgb -> the name of the coloured light on it, or None in normal light"""
    h, s, v = colorsys.rgb_to_hsv(*(float(x) for x in rgb))
    h *= 360
    if v < 0.1:                                               # too dark to tell
        return None
    if h >= 342 or h <= 8:
        return "red" if s >= 0.75 else None
    return next(name for top, name in NAMES if h < top) if h >= 50 and s >= 0.45 else None


def shot_light(source, frames):
    """source = the clip's Frames, frames = [(frame number, shot)] -> {shot number: colour} for the shots in coloured light"""
    app, seen = identity.face_app(), {}
    for k, shot in frames:
        im = source.data[k].numpy()
        h, w = im.shape[:2]
        for _, _, size, _, (x0, y0, x1, y1) in identity.faces(app, im):
            if size < 0.03:
                continue
            dx, dy = x1 - x0, y1 - y0
            part = im[max(0, int((y0 + 0.3 * dy) * h)):int((y1 - 0.25 * dy) * h), max(0, int((x0 + 0.25 * dx) * w)):int((x1 - 0.25 * dx) * w)]
            if part.size:
                seen.setdefault(shot["index"], []).append((colour(np.median(part.reshape(-1, 3), 0) / 255), size))
    out = {}
    for n, found in seen.items():
        votes = {}
        for c, size in found:
            votes[c] = votes.get(c, 0) + size                 # a big face counts for more
        best = max((c for c in votes if c), key=votes.get, default=None)
        if best and sum(v for c, v in votes.items() if c) > sum(votes.values()) / 2:
            out[n] = best
    return out
