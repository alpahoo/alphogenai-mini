"""Model Jutsu cut-out: put each person on plain studio grey (#D9D9D7) and crop to them.

Why: a busy photo background (a street, a bedroom) is a scene H3 can cut to, mostly at window ends. On plain grey there
is no scene to leak. Thin things (hoop earrings, loose hair) are kept by a second, zoomed-in pass over the head and
shoulders; colour bleeding from the old background into soft hair edges is removed (foreground colour estimate).
Only numpy / scipy / torch (all ComfyUI core requirements).
"""
import numpy as np
import torch
import torch.nn.functional as F
from scipy import ndimage

GREY = np.array([0xD9, 0xD9, 0xD7], np.float32) / 255.0


def _blur(a, k):
    """Box blur (k odd) of an [H,W,C] or [H,W] float array, done at 1/4 size for speed (the result is smooth anyway)."""
    t = torch.from_numpy(np.ascontiguousarray(a)).float()
    t = t[None, None] if t.ndim == 2 else t.permute(2, 0, 1)[None]
    h, w = t.shape[-2:]
    s = 4 if min(h, w) >= 64 else 1
    small = F.interpolate(t, size=(max(1, h // s), max(1, w // s)), mode="area") if s > 1 else t
    kk = max(3, (k // s) | 1)
    small = F.avg_pool2d(F.pad(small, (kk // 2,) * 4, mode="replicate"), kk, stride=1)
    out = F.interpolate(small, size=(h, w), mode="bilinear", align_corners=False) if s > 1 else small
    out = out[0, 0] if a.ndim == 2 else out[0].permute(1, 2, 0)
    return out.numpy()


def _largest(core):
    lab, n = ndimage.label(core)
    if n == 0:
        return None
    sizes = ndimage.sum(core, lab, range(1, n + 1))
    return lab == (1 + int(np.argmax(sizes)))


def _edge_ramp(side, top, left, bottom, right, width):
    """Blend weight for a crop: 1 inside, falling to 0 towards the crop edges that lie inside the picture."""
    yy = np.arange(side, dtype=np.float32)[:, None]
    xx = np.arange(side, dtype=np.float32)[None, :]
    big = np.float32(1e9)
    d = np.minimum.reduce([np.where(top, yy, big) + 0 * xx, np.where(bottom, side - 1 - yy, big) + 0 * xx,
                           np.where(left, xx, big) + 0 * yy, np.where(right, side - 1 - xx, big) + 0 * yy])
    return np.clip(d / max(1.0, width), 0.0, 1.0)


def _encode(encode, image):
    with torch.inference_mode():
        return encode(image)[0].detach().float().clamp(0, 1).cpu().numpy()


def person_mask(image, encode):
    """image [1,H,W,3] (0-1) -> soft mask [H,W] of the main person (numpy), or None if nobody is found.
    encode = the background-removal model's encode_image."""
    m = _encode(encode, image[:1, :, :, :3]).copy()
    H, W = m.shape
    main = _largest(m > 0.5)
    if main is None or main.sum() < 0.002 * H * W:
        return None
    ys, xs = np.nonzero(main)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    bh = y1 - y0
    # second pass, zoomed in on the head and shoulders: the model works at 1024 px, so in a full-body photo an
    # earring is only a few pixels wide in the first pass
    top = main[y0:y0 + max(1, int(0.12 * bh))]
    cols = np.nonzero(top.any(0))[0]
    head_w = cols.max() - cols.min() + 1
    side = int(min(H, W, max(3 * head_w, 0.3 * bh)))
    if side <= 0.75 * max(H, W) and side >= 64:
        cx = (cols.min() + cols.max()) // 2
        cy0 = int(np.clip(y0 - 0.08 * side, 0, H - side))
        cx0 = int(np.clip(cx - side // 2, 0, W - side))
        m2 = _encode(encode, image[:1, cy0:cy0 + side, cx0:cx0 + side, :3])
        w = _edge_ramp(side, cy0 > 0, cx0 > 0, cy0 + side < H, cx0 + side < W, 0.12 * side)
        region = m[cy0:cy0 + side, cx0:cx0 + side]
        m[cy0:cy0 + side, cx0:cx0 + side] = w * m2 + (1 - w) * region
    # keep the person and whatever touches or hangs right next to them (earrings); drop far-away blobs
    main = _largest(m > 0.5)
    if main is None:
        return None
    ys, xs = np.nonzero(main)
    reach = max(3.0, 0.03 * max(ys.max() - ys.min(), xs.max() - xs.min()))
    near = ndimage.distance_transform_edt(~main) <= reach
    soft = m > 0.02
    lab, _ = ndimage.label(soft)
    ids = np.unique(lab[near & soft])
    keep = np.isin(lab, ids[ids > 0])
    return np.where(keep, m, 0.0).astype(np.float32)


def composite(image, m, pad=0.06):
    """Person on plain grey, cropped to them with a margin. image [1,H,W,3], m [H,W] -> [1,h,w,3]."""
    im = image[0, :, :, :3].float().cpu().numpy()
    H, W = m.shape
    k = int(0.03 * max(H, W)) | 1
    bg = 1.0 - m
    B = _blur(im * bg[..., None], k) / (_blur(bg, k)[..., None] + 1e-4)       # the old background colour near each pixel
    a = m[..., None]
    fg = np.clip((im - (1.0 - a) * B) / np.maximum(a, 0.05), 0.0, 1.0)       # its colour removed from soft edges
    out = a * fg + (1.0 - a) * GREY
    ys, xs = np.nonzero(m > 0.1)
    y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
    p = int(pad * max(y1 - y0, x1 - x0))
    y0, y1, x0, x1 = max(0, y0 - p), min(H, y1 + p), max(0, x0 - p), min(W, x1 + p)
    out = out[y0:y1, x0:x1]
    # where the crop is cut off by the picture edge (a half-body photo), that side stays cut: H3 sees a framed photo
    return torch.from_numpy(np.ascontiguousarray(out))[None]


def cut_out(image, encode):
    """-> (picture on grey [1,h,w,3], note). Falls back to the picture as it is when no person is found."""
    m = person_mask(image, encode)
    if m is None:
        return image[:1], "no person found, picture used as it is"
    return composite(image, m), "cut out onto grey"
