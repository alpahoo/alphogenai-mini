"""Model Jutsu cut check: frames next to a cut that do not belong to their shot are replaced by the nearest good frame of
the same shot, and every replacement is reported.

Why: H3 packs 4 frames into one latent, so a few frames on one side of a cut can show the other side (the next shot
too early, a made-up scene, or a flash of the source person). Those frames are found by their LAYOUT: each frame is
compared, as a blurred brightness map, with the source frame at the same time and with the source frames across the cut.
Faces, clothes and colours do not matter at that blur, so a swapped person in the right shot still matches; a frame
from the wrong shot or an invented room does not. Pure numpy (ComfyUI core).
"""
import numpy as np

ZONE_BEFORE, ZONE_AFTER = 16, 6     # frames checked on each side of a cut
MAX_RUN = 10                        # never freeze more than this many frames on one side of a cut
COPY = 3                            # up to this many wrong frames before a cut are replaced by a copy; a longer run is made again
LEAD = 5                            # ... by H3, going on from this many good frames. 22 frames are enough: ZONE_BEFORE + LEAD = 21


def layout(frames, count=None):
    """[T,H,W,3] float 0-1 (torch or numpy) -> [T, 18*32] zero-mean unit-variance blurred brightness maps.
    Done 16 frames at a time, so a 30 s clip never needs a second full-size copy in RAM."""
    out = []
    count = count or frames.shape[0]
    for i in range(0, count, 16):
        a = frames[i:min(count, i + 16)]
        a = a if isinstance(a, np.ndarray) else a.float().cpu().numpy()
        g = a[..., :3].mean(-1)                                        # t,H,W
        t, H, W = g.shape
        hs, ws = max(1, H // 18), max(1, W // 32)
        out.append(g[:, :hs * 18, :ws * 32].reshape(t, 18, hs, 32, ws).mean((2, 4)).reshape(t, -1))
    g = np.concatenate(out)
    g = g - g.mean(1, keepdims=True)
    return g / (g.std(1, keepdims=True) + 1e-6)


def corr(a, b):
    return float((a * b).mean())


def find_bad(gen_l, src_l, cuts, count):
    """-> {frame: (reason, replacement_frame)} for frames near cuts that do not belong to their shot:
      - it looks like the other side of the cut (the next shot too early, or the last shot too late), or
      - it changed although the source did not: compared with a frame of the same shot just outside the checked
        zone, the made frame moved away much more than the source frame did (an invented scene, a flash). A whip pan
        or other real motion in the source changes the source too, so it is left alone."""
    bounds = [0] + [c for c in sorted(cuts) if 0 < c < count] + [count]
    own = np.array([corr(gen_l[i], src_l[i]) for i in range(count)])
    bad = {}
    for k in range(1, len(bounds) - 1):
        c = bounds[k]
        for side, a, b, other in ((-1, bounds[k - 1], c, (c, min(bounds[k + 1], c + 8))),
                                  (1, c, bounds[k + 1], (max(bounds[k - 1], c - 8), c))):
            others = src_l[other[0]:other[1]]

            def other_side(i):
                return max((corr(gen_l[i], x) for x in others), default=-1.0)

            def is_good(i):                      # matches its own shot clearly better than the other side
                return own[i] >= other_side(i) + 0.1 and own[i] > 0.3

            zone = range(max(a, c - ZONE_BEFORE), c) if side < 0 else range(c, min(b, c + ZONE_AFTER))
            ref = max(a, c - ZONE_BEFORE - 1) if side < 0 else min(b - 1, c + ZONE_AFTER)
            flagged = []
            for i in zone:
                o = other_side(i)
                wrong_side = o > own[i] + 0.2 and o > 0.3
                src_steady = corr(src_l[i], src_l[ref])
                changed = (i != ref and src_steady >= 0.8 and src_steady - corr(gen_l[i], gen_l[ref]) > 0.25
                           and own[i] < min(0.55, own[ref] - 0.15))
                if wrong_side or changed:
                    flagged.append(i)
            if not flagged:
                continue
            # the bad frames touching the cut are replaced by the nearest frame of the same shot that is itself good
            if side < 0:
                run, i = [], c - 1
                while i >= a and i in flagged:
                    run.append(i)
                    i -= 1
                good = i
                while good >= a and not is_good(good) and c - good <= MAX_RUN + 4:
                    good -= 1
            else:
                run, i = [], c
                while i < b and i in flagged:
                    run.append(i)
                    i += 1
                good = i
                while good < b and not is_good(good) and good - c <= MAX_RUN + 4:
                    good += 1
            if not run:
                continue
            ok = a <= good < b and is_good(good) and abs(good - c) <= MAX_RUN + 4 and len(run) <= MAX_RUN
            for i in range(min(run), max(run) + 1) if side < 0 else range(min(run), max(run) + 1):
                bad[i] = ("does not match its shot", good) if ok else ("left as is", None)
    return bad


def long_runs(gen_l, src_l, cuts, count):
    """-> [(first wrong frame, cut)]: more than COPY wrong frames in a row right before a cut, with LEAD good frames of the same
    shot before them. H3 makes these again: one frame copied that often looks stuck (21 Dec). Really wrong frames begin with a jump;
    without one the frames are right and only look different (a white jacket for a black one in a whip pan)."""
    bad, edges, out = find_bad(gen_l, src_l, cuts, count), [0] + sorted(cuts), []
    for k, c in enumerate(edges[1:]):
        a = c
        while a - 1 in bad and a > edges[k]:
            a -= 1
        if c - a > COPY and a - LEAD >= edges[k] and jumps(gen_l, src_l, a) and all(corr(gen_l[i], src_l[i]) > 0.3 for i in range(a - LEAD, a)):
            out.append((a, c))
    return out


def jumps(gen_l, src_l, i):
    """The made video changes from frame i-1 to i and the source does not. Wrong frames: 0.58 or less against 0.99; right ones 0.95."""
    return corr(gen_l[i], gen_l[i - 1]) < corr(src_l[i], src_l[i - 1]) - 0.2


def same_light(new, last, src_new, src_last):
    """Frames made again came out 3-8 % darker than the ones before them: one factor per colour takes that away, so the join is not
    seen. A change of light that is in the source stays."""
    mean = lambda x: x.reshape(-1, 3).mean(0) + 1e-3
    factor = mean(last) / mean(new[0]) * mean(src_new) / mean(src_last)
    return (new * factor.clamp(0.9, 1.1)).clamp(0, 1)


def repair(frames, source, cuts, count):
    """frames, source: [T,H,W,3] torch tensors. -> (frames, report lines). The frames are changed IN PLACE: a second
    copy of a 30 s clip (~9 GB at 768p) would not fit next to the models in 64 GB of RAM."""
    gen_l, src_l = layout(frames, count), layout(source, count)
    bad = find_bad(gen_l, src_l, cuts, count)
    fixed = [i for i, (_, g) in bad.items() if g is not None]
    left = [i for i, (_, g) in bad.items() if g is None]
    keep = {g: frames[g].clone() for g in {bad[i][1] for i in fixed}}   # the few good frames, copied first
    for i in fixed:
        frames[i] = keep[bad[i][1]]
    out = frames
    lines = []
    for label, items in (("replaced by the nearest good frame of the same shot", fixed),
                         ("do not match their shot but were left as is (too many in a row, or no good frame near)", left)):
        if items:
            items = sorted(items)
            runs, cur = [], [items[0]]
            for i in items[1:]:
                if i == cur[-1] + 1:
                    cur.append(i)
                else:
                    runs.append(cur)
                    cur = [i]
            runs.append(cur)
            lines.append(f"{len(items)} frame(s) {label}: " +
                         ", ".join(f"{r[0] / 24:.2f}-{(r[-1] + 1) / 24:.2f} s" for r in runs))
    return out, lines or ["every frame next to a cut matches its shot"]
