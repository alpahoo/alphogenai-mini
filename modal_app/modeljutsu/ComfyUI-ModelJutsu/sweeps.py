"""Model Jutsu: where a fast camera move (a whip pan) at the start of a shot lands. The prompt writer is shown the frames after it,
not the blur."""
import re
import torch
import torch.nn.functional as F

FPS_OUT = 24

MATCH = 0.35        # layout match of a shot's 2nd and 9th frame: clean cuts on 11 clips 0.40-0.95, sweeps -0.12 to 0.32
BLUR = 0.5          # sharpness in the sweep / after it: real sweeps 0.32-0.42; a fight 0.61-0.78, smoke 2.1


def _gray(frames, size):
    return F.interpolate(frames.movedim(-1, 1).float(), size=size, mode="area").mean(1).cpu()


def sweep_end(frames, a, e):
    """The shot [a, e) starts in a camera sweep: the frame where the sweep lands. None = it does not."""
    if e - a < 12:
        return None
    part = frames[a:min(a + 18, e)]
    g = _gray(part, (36, 64))
    x, y = g[1] - g[1].mean(), g[8] - g[8].mean()
    if float((x * y).sum() / ((x * x).sum() * (y * y).sum() + 1e-12) ** 0.5) >= MATCH:
        return None
    d = (g[1:] - g[:-1]).abs().mean((1, 2))
    land = next((i for i in range(1, min(len(d), 15)) if d[i] < 0.5 * d[:i].max()), None)
    if land is None:
        return None
    sharp = (_gray(part, (180, 320)).diff(dim=2)).abs().mean((1, 2))
    return a + land if sharp[:land].min() < BLUR * sharp[min(land + 2, len(sharp) - 1)] else None


# ---------------------------------------------------------------- a sweep at the END of a shot (22 Dec)
# The writer sees about one frame a second, so a whip in a shot's last few frames was never seen: it wrote "static". H3, told
# "static" and shown the whip, made the whip 7 frames early and swung back (three girls, shot 2, switch "redraw every shot").
START = 0.012       # sideways shift per frame (share of the width) where the sweep starts: still 0.000-0.006, the start 0.016
PEAK = 0.04         # it is a sweep only if the shift reaches this: the whip 0.043-0.23; handheld sway stays under 0.01


def _shift(a, b):
    """Sideways move of the picture from frame a to frame b (phase correlation), as a share of the width: + = to the right."""
    w = a.shape[-1]
    win = torch.hann_window(a.shape[-2])[:, None] * torch.hann_window(w)[None]
    A, B = torch.fft.rfft2((a - a.mean()) * win), torch.fft.rfft2((b - b.mean()) * win)
    r = torch.fft.irfft2(B * A.conj() / ((B * A.conj()).abs() + 1e-9), s=a.shape)
    k = int(r.mean(0).argmax())
    return (k if k <= w // 2 else k - w) / w


def sweep_out(frames, a, e):
    """The shot [a, e) ends in a fast camera sweep: -> (first frame of it, 'left' or 'right' = where the camera turns). None = it does not."""
    if e - a < 12:
        return None
    lo = max(a, e - 24)
    g = _gray(frames[lo:e], (135, 240))
    s = [_shift(g[i - 1], g[i]) for i in range(1, len(g))]          # s[i - 1]: frame lo + i - 1 -> lo + i
    run = len(s)
    while run > 0 and abs(s[run - 1]) >= START:
        run -= 1
    if len(s) - run < 2 or max(abs(x) for x in s[run:]) < PEAK:
        return None
    sharp = (_gray(frames[lo:e], (180, 320)).diff(dim=2)).abs().mean((1, 2))
    if run < 1 or float(sharp[run + 1:].min()) >= BLUR * float(sharp[:run + 1].median()):
        return None             # the picture stays sharp: somebody moving fast past a still camera (train fight 0.68), not a whip (0.33-0.46)
    move = sum(s[run:run + 2])                                         # its clean start: deep in the blur the shift is noise
    return lo + run + 1, ("left" if move > 0 else "right")             # the picture moves right = the camera turns left


def sweep_way(frames, a):
    """Which way the camera turns in the first frames of a shot that opens in a sweep: 'left' or 'right'."""
    g = _gray(frames[a:a + 3], (135, 240))
    return "left" if _shift(g[0], g[1]) + _shift(g[1], g[2]) > 0 else "right"


def add_whips(prompt, shots):
    """A sentence for every shot that ends in a sweep and has no timed camera move near it in the text."""
    from .prompting import TIME_RE, fmt_time, split_sections
    sec, _ = split_sections(prompt)
    desc = sec.get("detailed_description", "")
    done = []
    for s in shots:
        line = next((x for x in desc.splitlines() if x.startswith(f"[Shot {s['index']}]")), None)
        if s.get("lands") and s.get("lands_way") and line and "settles" not in line:
            # the end of a sweep that crosses the cut: told nothing, H3 opened the shot already still (three girls, shot 3)
            m = re.match(r"(\[Shot \d+\].*?[^\d\s]\.)(?=\s|$)", line)          # its first sentence (a time has dots too)
            if m:
                t0, t1 = fmt_time(s["start_frame"] / FPS_OUT), fmt_time(s["lands"] / FPS_OUT)
                new = line.replace(m.group(1), m.group(1) + f" At {t0}, the shot opens on the end of a fast camera whip to the {s['lands_way']},"
                                   f" the picture smeared, and at {t1} the camera settles.", 1)
                prompt, desc, line = prompt.replace(line, new, 1), desc.replace(line, new, 1), new
                done.append((s["index"], t0, s["lands_way"] + ", opening"))
        if not s.get("whip"):
            continue
        f, way = s["whip"]
        t = f / FPS_OUT
        if line is None:
            continue
        times = [m.group(0) for m in TIME_RE.finditer(line)]
        near = [x for x in times if abs(_secs(x) - t) < 0.25 and re.search(r"\bcamera\b|\bwhip|\bpan|\bswing", line[line.find(x):line.find(x) + 160])]
        if near:
            continue
        new = line.rstrip() + f" At {fmt_time(t)}, the camera whips fast to the {way}, and the whole picture smears into motion blur."
        prompt, desc = prompt.replace(line, new, 1), desc.replace(line, new, 1)
        done.append((s["index"], fmt_time(t), way))
    return prompt, done


def _secs(x):
    m, s = x.split(":")
    return int(m) * 60 + float(s)
