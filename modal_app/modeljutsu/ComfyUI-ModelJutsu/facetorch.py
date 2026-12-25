"""Model Jutsu faces without insightface: insightface's own buffalo_l models (SCRFD det_10g + ArcFace w600k_r50), run with torch.

Why: a fresh ComfyUI has no insightface, onnxruntime or OpenCV. This reads the same .onnx files with a small reader, runs them
with torch on the processor, and copies insightface's steps (and OpenCV's rounding for the resize and the face line-up), so the
faces, boxes and face matches are the ones insightface gives. Only numpy and torch are needed (both come with ComfyUI)."""
import hashlib
import logging
import os
import shutil
import struct
import threading
import urllib.request
import zipfile

import numpy as np
import torch
import torch.nn.functional as F

BUFFALO_URLS = ["https://github.com/deepinsight/insightface/releases/download/model-zoo/buffalo_l.zip",   # where insightface 2.1 gets it
                "https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip"]
MODEL_FILES = {"det_10g.onnx": (16923827, "5838f7fe053675b1c7a08b633df49e7af5495cee0493c7dcf6697200b85b5b91"),
               "w600k_r50.onnx": (174383860, "4c06341c33c2ca1f86781dab0e829f88ad5b64be9fba56e56bc9ebdefc619e43")}
ARCFACE_DST = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]],
                       dtype=np.float32)


# ---------------------------------------------------------------- the .onnx reader (protobuf wire format)

def _varint(b, i):
    r = s = 0
    while True:
        c = b[i]
        i += 1
        r |= (c & 0x7F) << s
        s += 7
        if c < 0x80:
            return r, i


def _fields(b):
    i, n = 0, len(b)
    while i < n:
        key, i = _varint(b, i)
        f, t = key >> 3, key & 7
        if t == 0:
            v, i = _varint(b, i)
        elif t == 1:
            v, i = b[i:i + 8], i + 8
        elif t == 5:
            v, i = b[i:i + 4], i + 4
        elif t == 2:
            ln, i = _varint(b, i)
            v, i = b[i:i + ln], i + ln
        else:
            raise ValueError(f"unknown protobuf wire type {t}")
        yield f, t, v


def _ints(v, t):
    if t == 0:
        return [v - (1 << 64) if v >= 1 << 63 else v]
    out, i = [], 0
    while i < len(v):
        x, i = _varint(v, i)
        out.append(x - (1 << 64) if x >= 1 << 63 else x)
    return out


_DT = {1: np.float32, 2: np.uint8, 3: np.int8, 6: np.int32, 7: np.int64, 9: np.bool_, 10: np.float16, 11: np.float64}


def _tensor(b):
    dims, dt, name, raw, fl, i64, i32 = [], 1, "", None, [], [], []
    for f, t, v in _fields(b):
        if f == 1:
            dims += _ints(v, t)
        elif f == 2:
            dt = v
        elif f == 8:
            name = v.decode()
        elif f == 9:
            raw = v
        elif f == 4:
            fl += list(np.frombuffer(v, np.float32)) if t == 2 else [struct.unpack("<f", v)[0]]
        elif f == 7:
            i64 += _ints(v, t)
        elif f == 5:
            i32 += _ints(v, t)
    if raw is not None:
        a = np.frombuffer(raw, _DT[dt]).copy()
    elif fl:
        a = np.array(fl, np.float32)
    elif i64:
        a = np.array(i64, np.int64)
    else:
        a = np.array(i32, _DT[dt])
    return name, a.reshape(dims)


def _attr(b):
    name, val, ints, floats = "", None, [], []
    for f, t, v in _fields(b):
        if f == 1:
            name = v.decode()
        elif f == 2:
            val = struct.unpack("<f", v)[0]
        elif f == 3:
            val = _ints(v, t)[0]
        elif f == 4:
            val = v.decode(errors="replace")
        elif f == 7:
            floats += list(np.frombuffer(v, np.float32)) if t == 2 else [struct.unpack("<f", v)[0]]
        elif f == 8:
            ints += _ints(v, t)
    return name, (val if val is not None else (ints or floats))


def read_onnx(path):
    graph = next(v for f, t, v in _fields(open(path, "rb").read()) if f == 7)
    nodes, inits, inputs, outputs = [], {}, [], []
    for f, t, v in _fields(graph):
        if f == 1:
            n = {"in": [], "out": [], "op": "", "attr": {}}
            for ff, tt, vv in _fields(v):
                if ff == 1:
                    n["in"].append(vv.decode())
                elif ff == 2:
                    n["out"].append(vv.decode())
                elif ff == 4:
                    n["op"] = vv.decode()
                elif ff == 5:
                    k, a = _attr(vv)
                    n["attr"][k] = a
            nodes.append(n)
        elif f == 5:
            k, a = _tensor(v)
            inits[k] = a
        elif f in (11, 12):
            name = next(vv.decode() for ff, tt, vv in _fields(v) if ff == 1)
            (inputs if f == 11 else outputs).append(name)
    return nodes, inits, [x for x in inputs if x not in inits][0], outputs


# ---------------------------------------------------------------- running it with torch

class Net:
    """The ops of det_10g and w600k_r50, in fp32 on the processor."""
    def __init__(self, path):
        self.nodes, inits, self.input, self.outputs = read_onnx(path)
        self.consts = {k: torch.from_numpy(np.array(v, copy=True, order="C")) for k, v in inits.items()}  # keeps 0-d numbers 0-d
        known = {"Conv", "Relu", "PRelu", "Sigmoid", "Add", "Mul", "BatchNormalization", "MaxPool", "AveragePool", "Shape",
                 "Gather", "Unsqueeze", "Slice", "Concat", "Resize", "Transpose", "Reshape", "Flatten", "Gemm"}
        unknown = {n["op"] for n in self.nodes} - known
        if unknown:
            raise RuntimeError(f"face model with unknown steps: {sorted(unknown)}")

    @torch.inference_mode()
    def __call__(self, x):
        env = dict(self.consts)
        env[self.input] = x
        for n in self.nodes:
            a, op, at = [env[i] if i else None for i in n["in"]], n["op"], n["attr"]
            if op == "Conv":
                p = at.get("pads", [0, 0, 0, 0])
                x0 = a[0]
                if p[0] != p[2] or p[1] != p[3]:
                    x0, p = F.pad(x0, (p[1], p[3], p[0], p[2])), [0, 0, 0, 0]
                y = F.conv2d(x0, a[1], a[2] if len(a) > 2 else None, at.get("strides", [1, 1]), (p[0], p[1]),
                             at.get("dilations", [1, 1]), at.get("group", 1))
            elif op == "Relu":
                y = torch.relu(a[0])
            elif op == "PRelu":
                y = torch.where(a[0] >= 0, a[0], a[0] * a[1])
            elif op == "Sigmoid":
                y = torch.sigmoid(a[0])
            elif op == "Add":
                y = a[0] + a[1]
            elif op == "Mul":
                y = a[0] * a[1]
            elif op == "BatchNormalization":
                y = F.batch_norm(a[0], a[3], a[4], a[1], a[2], False, 0.0, at.get("epsilon", 1e-5))
            elif op in ("MaxPool", "AveragePool"):
                p = at.get("pads", [0, 0, 0, 0])
                if p[0] != p[2] or p[1] != p[3]:
                    raise RuntimeError("uneven pooling pads")
                args = (a[0], at["kernel_shape"], at.get("strides", at["kernel_shape"]), (p[0], p[1]))
                y = (F.max_pool2d(*args, ceil_mode=bool(at.get("ceil_mode", 0))) if op == "MaxPool" else
                     F.avg_pool2d(*args, ceil_mode=bool(at.get("ceil_mode", 0)),
                                  count_include_pad=bool(at.get("count_include_pad", 0))))
            elif op == "Shape":
                y = torch.tensor(list(a[0].shape), dtype=torch.int64)
            elif op == "Gather":
                y = torch.index_select(a[0], at.get("axis", 0), a[1].reshape(-1)).reshape(
                    a[0].shape[:at.get("axis", 0)] + a[1].shape + a[0].shape[at.get("axis", 0) + 1:])
            elif op == "Unsqueeze":
                y = a[0]
                for ax in sorted(at["axes"]):
                    y = y.unsqueeze(ax)
            elif op == "Slice":
                y = a[0]
                starts, ends = a[1].tolist(), a[2].tolist()
                axes = a[3].tolist() if len(a) > 3 and a[3] is not None else list(range(len(starts)))
                steps = a[4].tolist() if len(a) > 4 and a[4] is not None else [1] * len(starts)
                for s, e, ax, st in zip(starts, ends, axes, steps):
                    idx = [slice(None)] * y.dim()
                    idx[ax] = slice(s, min(e, y.shape[ax]), st)
                    y = y[tuple(idx)]
            elif op == "Concat":
                y = torch.cat(a, at.get("axis", 0))
            elif op == "Resize":
                if (at.get("mode"), at.get("coordinate_transformation_mode"), at.get("nearest_mode")) != ("nearest", "asymmetric", "floor"):
                    raise RuntimeError("face model resize mode not supported")
                y = F.interpolate(a[0], size=[int(v) for v in a[3].tolist()[2:]], mode="nearest")
            elif op == "Transpose":
                y = a[0].permute(*at["perm"])
            elif op == "Reshape":
                shape = [a[0].shape[i] if v == 0 else v for i, v in enumerate(a[1].tolist())]
                y = a[0].reshape(shape)
            elif op == "Flatten":
                ax = at.get("axis", 1)
                y = a[0].reshape(int(np.prod(a[0].shape[:ax])), -1)
            elif op == "Gemm":
                bm = a[1].t() if at.get("transB", 0) else a[1]
                am = a[0].t() if at.get("transA", 0) else a[0]
                y = at.get("alpha", 1.0) * (am @ bm) + (at.get("beta", 1.0) * a[2] if len(a) > 2 else 0)
            env[n["out"][0]] = y
        return [env[o] for o in self.outputs]


# ---------------------------------------------------------------- OpenCV's resize and warpAffine, with its rounding

def cv_resize(img, w, h):
    """cv2.resize(img, (w, h)) for uint8 HxWxC, INTER_LINEAR, with OpenCV's fixed-point rounding."""
    H, W = img.shape[:2]

    def coefs(n, src, scale, clamp_weights):
        f = ((np.arange(n) + 0.5) * scale - 0.5).astype(np.float32)
        i = np.floor(f).astype(np.int64)
        f = (f - i.astype(np.float32)).astype(np.float32)
        if clamp_weights:                                      # columns: the weight goes to the edge pixel
            f = np.where(i < 0, np.float32(0), f)
            i = np.where(i < 0, 0, i)
            last = i >= src - 1
            f = np.where(last, np.float32(0), f)
            i = np.where(last, src - 1, i)
        a0 = np.rint((np.float32(1) - f) * np.float32(2048)).astype(np.int64)
        a1 = np.rint(f * np.float32(2048)).astype(np.int64)
        return np.clip(i, 0, src - 1), np.clip(i + 1, 0, src - 1), a0, a1    # rows: the edge row is repeated

    xi0, xi1, xa0, xa1 = coefs(w, W, W / w, True)
    yi0, yi1, ya0, ya1 = coefs(h, H, H / h, False)
    s = img.astype(np.int64)
    rows = s[:, xi0] * xa0[None, :, None] + s[:, xi1] * xa1[None, :, None]
    out = ((((rows[yi0] >> 4) * ya0[:, None, None]) >> 16) + (((rows[yi1] >> 4) * ya1[:, None, None]) >> 16) + 2) >> 2
    return out.clip(0, 255).astype(np.uint8)


def _fma(a, b, c):
    """a * b + c with one rounding to float32 (what the processor's fused multiply-add gives); exact in float64 for float32 inputs."""
    return (a.astype(np.float64) * b.astype(np.float64) + c.astype(np.float64)).astype(np.float32)


def cv_warp_affine(img, M, size):
    """cv2.warpAffine(img, M, (size, size), borderValue=0) for uint8 HxWxC, INTER_LINEAR, as OpenCV 5 computes it (float32 + FMA)."""
    H, W, C = img.shape
    m = np.asarray(M, np.float64)
    d = m[0, 0] * m[1, 1] - m[0, 1] * m[1, 0]
    d = 1.0 / d if d else 0.0
    a11, a22, a12, a21 = m[1, 1] * d, m[0, 0] * d, -m[0, 1] * d, -m[1, 0] * d
    A = np.array([[a11, a12, -a11 * m[0, 2] - a12 * m[1, 2]], [a21, a22, -a21 * m[0, 2] - a22 * m[1, 2]]]).astype(np.float32)
    f32 = np.float32
    x = np.broadcast_to(np.arange(size, dtype=f32)[None, :], (size, size))
    y = np.broadcast_to(np.arange(size, dtype=f32)[:, None], (size, size))
    sx = _fma(np.full_like(x, A[0, 0]), x, (A[0, 1] * y + A[0, 2]).astype(f32))
    sy = _fma(np.full_like(x, A[1, 0]), x, (A[1, 1] * y + A[1, 2]).astype(f32))
    ix, iy = np.floor(sx).astype(np.int64), np.floor(sy).astype(np.int64)

    def px(yy, xx):
        ok = (yy >= 0) & (yy < H) & (xx >= 0) & (xx < W)
        return img[np.clip(yy, 0, H - 1), np.clip(xx, 0, W - 1)].astype(f32) * ok[..., None]

    p00, p01, p10, p11 = px(iy, ix), px(iy, ix + 1), px(iy + 1, ix), px(iy + 1, ix + 1)
    al = np.broadcast_to((sx - ix.astype(f32))[..., None], p00.shape).astype(f32)
    be = np.broadcast_to((sy - iy.astype(f32))[..., None], p00.shape).astype(f32)
    r0, r1 = _fma(al, p01 - p00, p00), _fma(al, p11 - p10, p10)
    return np.clip(np.rint(_fma(be, r1 - r0, r0)), 0, 255).astype(np.uint8)


def umeyama(src, dst):
    """skimage SimilarityTransform().estimate(src, dst).params[:2] (skimage 0.26 _umeyama, same dtypes)."""
    src, dst = np.asarray(src), np.asarray(dst)
    num, dim = src.shape
    src_mean, dst_mean = src.mean(axis=0), dst.mean(axis=0)
    src_demean, dst_demean = src - src_mean, dst - dst_mean
    A = dst_demean.T @ src_demean / num
    d = np.ones((dim,), dtype=np.float64)
    if np.linalg.det(A) < 0:
        d[dim - 1] = -1
    T = np.eye(dim + 1, dtype=np.float64)
    U, S, V = np.linalg.svd(A)
    tol = S.max() * np.max(A.shape) * np.finfo(float).eps
    rank = np.count_nonzero(S > tol)
    if rank == 0:
        return None
    elif rank == dim - 1:
        if np.linalg.det(U) * np.linalg.det(V) > 0:
            T[:dim, :dim] = U @ V
        else:
            s = d[dim - 1]
            d[dim - 1] = -1
            T[:dim, :dim] = U @ np.diag(d) @ V
            d[dim - 1] = s
    else:
        T[:dim, :dim] = U @ np.diag(d) @ V
    scale = 1.0 / src_demean.var(axis=0).sum() * (S @ d)
    T[:dim, dim] = dst_mean - scale * (T[:dim, :dim] @ src_mean.T)
    T[:dim, :dim] *= scale
    return T[:2]


# ---------------------------------------------------------------- insightface's steps

class Face:
    def __init__(self, bbox, kps, det_score):
        self.bbox, self.kps, self.det_score, self.embedding = bbox, kps, det_score, None

    @property
    def normed_embedding(self):
        n = np.linalg.norm(self.embedding)
        return self.embedding / n if n > 0 else self.embedding


def _nms(dets, thresh=0.4):
    x1, y1, x2, y2, scores = dets[:, 0], dets[:, 1], dets[:, 2], dets[:, 3], dets[:, 4]
    areas = (x2 - x1 + 1) * (y2 - y1 + 1)
    order = np.argsort(-scores, kind="stable")
    keep = []
    while order.size > 0:
        i = order[0]
        keep.append(i)
        xx1, yy1 = np.maximum(x1[i], x1[order[1:]]), np.maximum(y1[i], y1[order[1:]])
        xx2, yy2 = np.minimum(x2[i], x2[order[1:]]), np.minimum(y2[i], y2[order[1:]])
        inter = np.maximum(0.0, xx2 - xx1 + 1) * np.maximum(0.0, yy2 - yy1 + 1)
        ovr = inter / (areas[i] + areas[order[1:]] - inter)
        order = order[np.where(ovr <= thresh)[0] + 1]
    return keep


class FaceApp:
    """Like insightface FaceAnalysis(name="buffalo_l", allowed_modules=["detection", "recognition"]), det_size 640x640, det_thresh 0.5."""
    def __init__(self, root, threads=8):
        folder = os.path.join(root, "models", "buffalo_l")
        if not _complete(folder):
            _download(os.path.join(root, "models"))
        for f, (size, sha) in MODEL_FILES.items():   # only the exact files these steps were checked with
            if _sha256(os.path.join(folder, f)) != sha:
                raise RuntimeError(f"{os.path.join(folder, f)} is not the expected face model file (delete it and it downloads again)")
        self.det = Net(os.path.join(folder, "det_10g.onnx"))
        self.rec = Net(os.path.join(folder, "w600k_r50.onnx"))
        self.threads = threads
        self.size = (640, 640)
        self.lock = threading.Lock()

    def _run(self, net, blob):
        old = torch.get_num_threads()
        torch.set_num_threads(self.threads)
        torch.set_flush_denormal(True)        # tiny numbers made the recogniser 2-7x slower; results checked against insightface
        try:
            return [o.numpy() for o in net(torch.from_numpy(blob))]
        finally:
            torch.set_flush_denormal(False)
            torch.set_num_threads(old)

    def detect(self, img):
        iw, ih = self.size
        im_ratio, model_ratio = img.shape[0] / img.shape[1], ih / iw
        if im_ratio > model_ratio:
            new_h = ih
            new_w = int(new_h / im_ratio)
        else:
            new_w = iw
            new_h = int(new_w * im_ratio)
        if new_w < 1 or new_h < 1:          # a picture a few pixels thin (insightface itself crashes here)
            return np.empty((0, 5), np.float32), np.empty((0, 5, 2), np.float32)
        det_scale = float(new_h) / img.shape[0]
        det_img = np.zeros((ih, iw, 3), np.uint8)
        det_img[:new_h, :new_w] = cv_resize(img, new_w, new_h)
        blob = ((det_img[..., ::-1].astype(np.float32) - np.float32(127.5)) * np.float32(1.0 / 128.0)).transpose(2, 0, 1)[None]
        outs = self._run(self.det, np.ascontiguousarray(blob, np.float32))
        scores_l, boxes_l, kps_l = [], [], []
        for idx, stride in enumerate((8, 16, 32)):
            scores, bbox, kps = outs[idx], outs[idx + 3] * stride, outs[idx + 6] * stride
            h, w = ih // stride, iw // stride
            centers = (np.stack(np.mgrid[:h, :w][::-1], axis=-1).astype(np.float32) * stride).reshape(-1, 2)
            centers = np.stack([centers] * 2, axis=1).reshape(-1, 2)
            pos = np.where(scores >= 0.5)[0]
            boxes = np.stack([centers[:, 0] - bbox[:, 0], centers[:, 1] - bbox[:, 1],
                              centers[:, 0] + bbox[:, 2], centers[:, 1] + bbox[:, 3]], axis=-1)
            pts = np.stack([centers[:, i % 2] + kps[:, i] for i in range(10)], axis=-1).reshape(-1, 5, 2)
            scores_l.append(scores[pos])
            boxes_l.append(boxes[pos])
            kps_l.append(pts[pos])
        if sum(s.size for s in scores_l) == 0:
            return np.empty((0, 5), np.float32), np.empty((0, 5, 2), np.float32)
        scores = np.vstack(scores_l)
        order = np.argsort(-scores.ravel(), kind="stable")
        pre = np.hstack((np.vstack(boxes_l) / det_scale, scores)).astype(np.float32, copy=False)[order]
        kpss = (np.vstack(kps_l) / det_scale)[order]
        order = np.argsort(-pre[:, 4], kind="stable")
        pre, kpss = pre[order], kpss[order]
        keep = _nms(pre)
        return pre[keep], kpss[keep]

    def get(self, img):
        """img: BGR uint8 HxWx3 (as insightface takes it) -> [Face] with bbox, kps, det_score, embedding, normed_embedding"""
        with self.lock:
            dets, kpss = self.detect(img)
            out = []
            for i in range(dets.shape[0]):
                f = Face(dets[i, 0:4], kpss[i], dets[i, 4])
                M = umeyama(f.kps, ARCFACE_DST)
                if M is None:                    # five landmarks on one spot: no face to line up
                    f.embedding = np.zeros(512, np.float32)
                else:
                    crop = cv_warp_affine(img, M, 112)
                    blob = ((crop[..., ::-1].astype(np.float32) - np.float32(127.5)) * np.float32(1.0 / 127.5)).transpose(2, 0, 1)[None]
                    f.embedding = self._run(self.rec, np.ascontiguousarray(blob, np.float32))[0].flatten()
                out.append(f)
            return out


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for b in iter(lambda: fh.read(1 << 22), b""):
            h.update(b)
    return h.hexdigest()


def _complete(folder):
    return all(os.path.isfile(os.path.join(folder, f)) and os.path.getsize(os.path.join(folder, f)) == size
               for f, (size, _) in MODEL_FILES.items())


def _download(models_dir):
    """buffalo_l.zip from insightface's own release, into models/insightface/models/buffalo_l, the folder insightface itself uses
    (so a later insightface install finds it). Saved under temporary names and checked before anything is moved into place."""
    os.makedirs(models_dir, exist_ok=True)
    part = os.path.join(models_dir, "buffalo_l.zip.part")
    errors = []
    for url in BUFFALO_URLS:
        try:
            logging.info(f"Model Jutsu: downloading the face model (290 MB) from {url}")
            with urllib.request.urlopen(url, timeout=60) as r, open(part, "wb") as fh:
                shutil.copyfileobj(r, fh, 1 << 20)
            with zipfile.ZipFile(part) as z:
                tmp = os.path.join(models_dir, "buffalo_l.part")
                shutil.rmtree(tmp, ignore_errors=True)
                os.makedirs(tmp)
                for info in z.infolist():
                    name = os.path.basename(info.filename)
                    if name.endswith(".onnx"):
                        with z.open(info) as src, open(os.path.join(tmp, name), "wb") as dst:
                            shutil.copyfileobj(src, dst, 1 << 20)
            for f, (size, sha) in MODEL_FILES.items():
                if _sha256(os.path.join(tmp, f)) != sha:
                    raise RuntimeError(f"{f} in the download is not the expected file")
            folder = os.path.join(models_dir, "buffalo_l")
            os.makedirs(folder, exist_ok=True)
            for name in os.listdir(tmp):
                os.replace(os.path.join(tmp, name), os.path.join(folder, name))
            shutil.rmtree(tmp, ignore_errors=True)
            os.replace(part, os.path.join(models_dir, "buffalo_l.zip"))
            return
        except Exception as e:
            errors.append(f"{url}: {e}")
    raise RuntimeError("the face model could not be downloaded (" + "; ".join(errors) + ")")
