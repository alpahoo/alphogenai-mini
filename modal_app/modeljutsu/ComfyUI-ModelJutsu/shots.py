"""Model Jutsu cut finder (numpy only, so the tests run it without ComfyUI). Input: the source frames shrunk to
[n, 36, 64, 3] floats in 0..1 (area-resized). Output: the first frame of every shot after the first.

Pass 1 and 2 are v3's finder unchanged (shots at least MIN_SHOT_SECONDS apart):
  1  colour cuts and whip pans: a one-frame colour jump to a new look, or a burst of motion that lands somewhere new;
  2  picture jumps the colour test cannot see (monochrome footage, two shots with the same colours).
Pass 3 (v4) finds SHORT shots, down to MIN_SHORT_FRAMES, that pass 1-2 skip because they sit closer than
MIN_SHOT_SECONDS to another cut (montage: a 0.33-s shot between two longer ones). Only a clean hard cut counts here:
  - the frame does not match the frame before it even after the best shift of up to 3 pixels in each direction
    (camera pans, hand and hair motion line up again; a new shot does not), and
  - that mismatch is an isolated one-frame spike, at least ISOLATION times the same measure on the frames just before
    and just after it (fast motion, whip pans and motion blur raise several frames in a row), and
  - the brightness layout of the 3 frames after it differs from the 3 frames before it;
  - a short piece that returns to the look it came from (a flash, a strobe, an inserted white or black frame, a
    cutaway and back within MIN_SHOT_SECONDS) is not a shot: neither end of it is taken.
Measured on the real clips (cap man, 30 s two men, girls4, montage, train, Shelby): every hard cut has a shifted
mismatch of 0.10-0.27 and isolation 3.2-35; no other frame reaches isolation 2.7 with a mismatch above 0.05.
"""
import numpy as np

FPS = 24
MIN_SHOT_SECONDS = 0.6          # passes 1-2 (v3): no two cuts closer than this
MIN_SHORT_FRAMES = 4            # pass 3: the shortest shot that is kept (1/6 s); shorter pieces are flashes or glitches
SHIFT = 3                       # pixels (of 64x36) a frame may move against the one before it and still match
ISOLATION = 2.5


def features(small):
    n = len(small)
    q = (small * 7.999).astype(np.int64)
    idx = (q[..., 0] * 64 + q[..., 1] * 8 + q[..., 2]).reshape(n, -1)
    H = np.stack([np.bincount(i, minlength=512) / i.size for i in idx])
    G = small.mean(3)
    d = np.r_[0.0, 0.5 * np.abs(H[1:] - H[:-1]).sum(1)]
    p = np.r_[0.0, np.abs(G[1:] - G[:-1]).mean((1, 2))]
    return H, G, d, p


def shifted_mismatch(G, R=SHIFT):
    """q[i] = the smallest mean brightness difference between frame i and frame i-1 over shifts of up to R pixels."""
    n, h, w = G.shape
    q = np.zeros(n)
    if n < 2:
        return q
    best = np.full(n - 1, np.inf)
    a, b = G[1:], G[:-1]
    for dy in range(-R, R + 1):
        for dx in range(-R, R + 1):
            A = a[:, max(0, dy):h + min(0, dy), max(0, dx):w + min(0, dx)]
            B = b[:, max(0, -dy):h + min(0, -dy), max(0, -dx):w + min(0, -dx)]
            best = np.minimum(best, np.abs(A - B).mean((1, 2)))
    q[1:] = best
    return q


def _v3_cuts(n, H, G, d, p, threshold):
    burst = np.convolve(p, np.ones(9))[4:4 + n]          # also for a clip of under 9 frames
    gap = max(1, int(round(MIN_SHOT_SECONDS * FPS)))

    def scene_change(i):
        before = H[max(0, i - 9):max(1, i - 3)].mean(0)
        after = H[min(n - 1, i + 3):min(n, i + 9)].mean(0)
        return 0.5 * float(np.abs(after - before).sum())

    def is_cut(i):
        sc = scene_change(i)
        return (d[i] >= threshold and sc >= threshold * 1.25) or (burst[i] >= 4 * threshold and sc >= threshold)

    def layout_change(i):
        before = G[max(0, i - 9):max(1, i - 3)].mean(0)
        after = G[min(n - 1, i + 3):min(n, i + 9)].mean(0)
        return float(np.abs(after - before).mean())

    def is_jump(i):
        around = np.r_[p[max(1, i - 8):i], p[i + 1:min(n, i + 9)]]
        motion = float(np.median(around)) if len(around) else 0.0
        return p[i] >= 0.5 * threshold and p[i] >= 6 * max(motion, 0.004) and layout_change(i) >= 0.25 * threshold

    def pick(score, test, cuts):
        for i in np.argsort(-score, kind="stable"):
            if score[i] < 0.8:
                break
            if i < gap or n - i < gap // 2:
                continue
            if all(abs(i - c) >= gap for c in cuts) and test(int(i)):
                cuts.append(int(i))
        return cuts

    cuts = pick(np.maximum(d / threshold, burst / (4 * threshold)), is_cut, [])
    return pick(p / (0.5 * threshold), is_jump, cuts)


def _short_cuts(n, G, q, threshold, cuts):
    """Pass 3: clean hard cuts closer than MIN_SHOT_SECONDS to another cut (see the module text)."""
    k, gap = MIN_SHORT_FRAMES, int(round(MIN_SHOT_SECONDS * FPS))
    new = 0.25 * threshold                        # brightness layout must change at least this much at a cut
    same = 0.15 * threshold                       # ... and a later look this close to the earlier one is a return

    def look(a, b):
        return G[max(0, a):max(1, min(n, b))].mean(0)

    def differ(x, y):                             # after the best shift of up to SHIFT pixels (camera moves)
        h, w = x.shape
        return min(float(np.abs(x[max(0, dy):h + min(0, dy), max(0, dx):w + min(0, dx)]
                                - y[max(0, -dy):h + min(0, -dy), max(0, -dx):w + min(0, -dx)]).mean())
                   for dy in range(-SHIFT, SHIFT + 1) for dx in range(-SHIFT, SHIFT + 1))

    def temporary(i):
        """i starts a piece that returns to the look before it, or ends a piece that left the look after it:
        a flash, a strobe, an inserted white/black frame or a cutaway of under MIN_SHOT_SECONDS"""
        before, after = look(i - 3, i), look(i, i + 3)
        if any(differ(look(j, j + 3), before) < same for j in range(i + 1, min(n - 2, i + gap))):
            return True
        return any(differ(look(j - 3, j), after) < same for j in range(max(3, i - gap + 1), i))

    found = []
    for i in np.argsort(-q, kind="stable"):
        i = int(i)
        if q[i] < 0.4 * threshold:
            break
        if i < k or n - i < k:
            continue
        if any(abs(i - c) < k for c in cuts + found):
            continue
        if q[i] < ISOLATION * max(q[i - 1], q[i + 1], 1e-3):
            continue
        if differ(look(i, i + 3), look(i - 3, i)) < new:
            continue
        if temporary(i):
            continue
        found.append(i)
    return found


def _same_room_cuts(small, cuts):
    """A cut inside one room, where only the person changes: one frame that differs a lot between calm frames (4 Dec, drama: the older
    man became the waitress, the room stayed). Sharpest other moment in six test clips: 2.3."""
    d = np.r_[0.0, np.abs(small[1:] - small[:-1]).mean((1, 2, 3))]
    out = []
    for i in range(MIN_SHORT_FRAMES, len(d) - MIN_SHORT_FRAMES):
        sharp = d[i] / (max(d[j] for k in (1, 2, 3) for j in (i - k, i + k)) + 0.002)
        if ((sharp >= 4 and d[i] >= 0.03) or (sharp >= 2.6 and d[i] >= 0.07)) and all(abs(i - c) >= MIN_SHORT_FRAMES for c in cuts):
            out.append(i)
    return out


def find_cuts(small, threshold=0.2, short=True):
    """-> sorted cut frames. short=False gives exactly v3's result."""
    small = np.asarray(small, dtype=np.float32)
    n = len(small)
    if n < 3:
        return []
    H, G, d, p = features(small)
    cuts = _v3_cuts(n, H, G, d, p, threshold)
    if short:
        cuts = cuts + _short_cuts(n, G, shifted_mismatch(G), threshold, list(cuts))
        cuts = cuts + _same_room_cuts(small, cuts)
    return sorted(cuts)
