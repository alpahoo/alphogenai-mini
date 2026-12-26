"""Model Jutsu pieces: how a clip is divided for H3. A piece is `size` frames made by H3 in one go; some of them are kept.
- A long shot needs the full 124 frames (5.2 s), the shortest H3 was trained on: with 90 or 107 it lost its place in the source
  video and moved 15 frames late (4 Dec, girls4). What is not needed of them is made and thrown away.
- One shot per piece: with 5 cuts in one piece H3 left the original man in half of the shots, with 1 cut in 3 of 14 (4 Dec,
  montage). So where the shots are short the pieces are short too, and end exactly on a cut.
- Every piece after the first begins with frames that are already finished, also when a new shot starts there, so H3 goes on from
  people who are already swapped. A piece that began on the cut itself left a bit of the original woman in a fast camera move."""
SIZES = tuple(range(22, 125, 17))       # H3 makes 17k+5 frames
FULL = SIZES[-1]
GUIDES = (22, 5)                        # finished frames a piece begins with, also 17k+5
SINGLE = 243                            # AlphoGen: longest clip made in one go (10 s). H3 is trained on about 124 to 362 frames
SHORT = 48                              # frames: only pieces with nothing but shots up to this long may be short


def single(count, cuts=()):
    """AlphoGen: one piece for a clip without cuts that is too long for FULL but not for SINGLE, else None. Nothing has to be joined,
    and no mistake at the end of a first piece is carried into a second one. It needs a card with much memory.
    27 Dec: a 10 s take followed the motion but kept the source person in every frame, so this is an experiment and off by default."""
    if any(0 < int(c) < count for c in cuts) or not FULL < count <= SINGLE:
        return None
    size = next(x for x in range(FULL + 17, SINGLE + 1, 17) if x >= count)
    return [{"start": 0, "guide": 0, "size": size, "first": 0, "end": count}]


def plan(count, cuts=()):
    """count = frames of the clip; cuts = first frame of every shot after the first.
    -> [{start, guide, size, first, end}]: H3 makes frames start..start+size-1, frames first..end-1 are kept."""
    cuts = sorted({int(c) for c in cuts if 0 < int(c) < count})
    is_cut = set(cuts) | {count}
    edges = [0] + cuts + [count]
    best, back = [float("inf")] * (count + 1), [None] * (count + 1)
    best[0] = 0.0
    for c in range(count):
        if best[c] == float("inf"):
            continue
        options = []
        for size in SIZES:
            for guide in ((0,) if c == 0 else GUIDES):
                for head in range(0, 17 if guide and size < FULL else 1):           # frames made again, so that the piece ends on a cut
                    start = c - guide - head
                    if start >= 0 and start + size > c:
                        options.append((start, guide, head, size))
        for start, guide, head, size in options:
            blocked = sum(1 for x in cuts if start < x < c)         # a cut in what was made before: H3 runs a shot behind
            stop = start + size
            for e in range(c + 1 if size == FULL else max(c + 1, stop - 16), min(count, stop) + 1):
                if size < FULL and e not in is_cut:
                    continue
                inside = [x for x in cuts if c < x < e]
                if size < FULL and max(min(b, e) - a for a, b in zip(edges, edges[1:]) if a < e and b > c) > SHORT:
                    continue                                        # (a = start of the shot)
                cost = (best[c] + 1 + size / 60                     # time: about 60 s a piece + 1 s a frame
                        + (0 if e in is_cut else 0.3)               # the next piece goes on in the middle of a shot
                        + 4 * blocked + 6 * max(0, len(inside) - 1) + 2.5 * len(inside)
                        + sum(0.5 for x in inside if x > e - 8)     # H3 is unsure about a cut in the last frames it makes
                        + (0 if guide != 5 else 0.2) + head / 100 + ((stop - e) / 1000) ** 2
                        + (0.3 if size < FULL and stop > e else 0))
                if cost < best[e] - 1e-9:
                    best[e], back[e] = cost, (c, start, guide, size)
    out, e = [], count
    while e > 0:
        c, start, guide, size = back[e]
        out.append({"start": start, "guide": guide, "size": size, "first": c, "end": e})
        e = c
    return out[::-1]


if __name__ == "__main__":
    import random
    import time
    for n, cuts in [(484, [38, 110, 199, 290]), (309, [23, 42, 64, 83, 106, 122, 141, 155, 170, 191, 210, 218, 238]), (124, []), (20, []),
                    (1511, [100, 220, 300, 420, 500, 640, 700, 900, 1000, 1100, 1300, 1400]), (720, []), (300, [5, 12, 30, 60, 64, 100, 220])]:
        t0 = time.time()
        p = plan(n, cuts)
        print(n, cuts, f"{len(p)} pieces {time.time() - t0:.2f} s, frames made {sum(x['size'] for x in p)}")
        print("   ", [(x["first"], x["end"], "size", x["size"], "guide", x["guide"]) for x in p])
    for _ in range(150):
        n = random.randint(1, 700)
        cuts = sorted(random.sample(range(n + 1), min(n, random.randint(0, 25))))
        p, at = plan(n, cuts), 0
        for x in p:
            assert x["first"] == at and x["end"] > at and x["end"] <= x["start"] + x["size"] and x["start"] >= 0
            assert x["start"] + x["guide"] <= at and (x["guide"] > 0) == (at > 0)
            at = x["end"]
        assert at == n
    print("150 random clips ok")
