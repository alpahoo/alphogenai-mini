"""Model Jutsu faces: finds faces and tells whose they are (insightface buffalo_l, on the processor).
Without insightface (a fresh ComfyUI has neither it nor onnxruntime) the same buffalo_l models run with torch in facetorch.py:
21 Dec, 358 pictures and 502 faces, same faces found, boxes within 0.0004 px, face matches 0.99999, big-face crops identical."""
import os

import numpy as np

_APP = {}


def face_app(root=None):
    if root is None:
        import folder_paths
        root = os.path.join(folder_paths.models_dir, "insightface")
    if root not in _APP:
        # 3 Dec, 32-thread CPU, 34 faces found every time: default threads 1260 ms per frame, 16 threads 780, 8 threads 400
        threads = max(1, min(8, (os.cpu_count() or 2) // 2))
        try:
            from insightface.app import FaceAnalysis
            import onnxruntime
        except Exception:                       # not installed: the same models with torch (facetorch.py), nothing to install
            from . import facetorch
            app = facetorch.FaceApp(root, threads=threads)
        else:
            opts = onnxruntime.SessionOptions()
            opts.intra_op_num_threads = threads
            app = FaceAnalysis(name="buffalo_l", root=root, allowed_modules=["detection", "recognition"],
                               providers=["CUDAExecutionProvider", "CPUExecutionProvider"], sess_options=opts)
            app.prepare(ctx_id=0, det_size=(640, 640))
        _APP.clear()
        _APP[root] = app
    return _APP[root]


def faces(app, rgb):
    """rgb uint8 HxWx3 -> [(cx, cy, width, embedding, box)] in fractions of the frame (box = x0, y0, x1, y1)"""
    bgr = np.ascontiguousarray(rgb[..., ::-1])
    h, w = bgr.shape[:2]
    out = []
    for f in app.get(bgr):
        x0, y0, x1, y1 = f.bbox
        out.append(((x0 + x1) / 2 / w, (y0 + y1) / 2 / h, (x1 - x0) / w, f.normed_embedding.astype(np.float32),
                    (x0 / w, y0 / h, x1 / w, y1 / h)))
    return out


def picture_identity(app, images):
    """-> unit embedding of the biggest face over a person's pictures, or None"""
    embs = []
    for im in images:
        fs = faces(app, im)
        if fs:
            embs.append(max(fs, key=lambda f: f[2])[3])
    if not embs:
        return None
    e = np.mean(embs, 0)
    return e / np.linalg.norm(e)


def head_pictures(people):
    """people: [{"person": n, "image": [1,H,W,3]}]. H3 smears a face that is small in a photo (3 Dec: likeness 0.20), so it also
    gets the head cut out large from the same photo (0.47, same time). Adds d["head"] to the picture with the biggest face."""
    import torch
    import comfy.utils
    best = {}
    for d in people:
        a = (d["image"][0].clamp(0, 1) * 255).round().to(torch.uint8).cpu().numpy()
        for f in faces(face_app(), a):
            size = (f[4][3] - f[4][1]) * a.shape[0]
            if size > best.get(d["person"], (0,))[0]:
                best[d["person"]] = (size, d, f[4])
    for size, d, (x0, y0, x1, y1) in best.values():
        h, w = d["image"].shape[1:3]
        r = 1.1 * max((x1 - x0) * w, (y1 - y0) * h)
        cx, cy = (x0 + x1) / 2 * w, (y0 + y1) / 2 * h
        part = d["image"][:, int(max(0, cy - r)):int(min(h, cy + r)), int(max(0, cx - r)):int(min(w, cx + r)), :3]
        k = 768 / (2 * r)
        size = round(part.shape[2] * k), round(part.shape[1] * k)
        d["head"] = comfy.utils.common_upscale(part.movedim(-1, 1), *size, "lanczos", "disabled").movedim(1, -1)
