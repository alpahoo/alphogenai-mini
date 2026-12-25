"""Model Jutsu clips: 24 fps frames kept as 8-bit, so a 1-minute 768p clip needs 4.5 GB of RAM instead of 18."""
import gc
import math
import os
import shutil
import subprocess
import tempfile
from fractions import Fraction

import numpy as np
import torch

from comfy_api.latest import InputImpl, Types


FPS = 24
MAX_FRAMES = 3592                                             # what H3 Relay's timeline allows (2.5 minutes)
PIXELS = {"1080": 2_073_600, "768": 1_000_000, "480": 500_000}


class Frames:
    """8-bit frames that read like an IMAGE: frames[k], frames[a:b] and frames[[..]] are floats 0-1; setting works too."""
    def __init__(self, data):
        self.data = data                                      # uint8 [T,H,W,3]
        self.shape = data.shape

    def __len__(self):
        return self.shape[0]

    def __getitem__(self, k):
        return self.data[k].float().div_(255)

    def __setitem__(self, k, v):
        self.data[k] = (v.float().clamp(0, 1) * 255).round().to(torch.uint8).cpu()

    def __iter__(self):                                       # for ComfyUI's video writer, which rounds down
        for x in self.data:
            yield x.float().add_(0.5).div_(255)

    def clone(self):
        return Frames(self.data.clone())


class Clip(InputImpl.VideoFromComponents):
    """A VIDEO that any ComfyUI node takes. Frames become floats only when a node asks for all of them."""
    def __init__(self, frames, audio):
        super().__init__(Types.VideoComponents(images=frames, audio=audio, frame_rate=Fraction(FPS)))
        self.frames, self.audio = frames, audio

    def get_components(self):
        return Types.VideoComponents(images=self.frames[:], audio=self.audio, frame_rate=Fraction(FPS))

    def get_dimensions(self):
        return self.frames.shape[2], self.frames.shape[1]

    def get_frame_count(self):
        return len(self.frames)

    def get_frame_rate(self):
        return Fraction(FPS)

    def get_duration(self):
        return len(self.frames) / FPS


def ffmpeg():
    """The installed ffmpeg, else the one of the Python package imageio-ffmpeg, else None: then PyAV does the same work
    (a fresh ComfyUI Desktop has no ffmpeg, but always has PyAV)."""
    if os.environ.get("MODELJUTSU_NO_FFMPEG"):                # to test the PyAV route on a PC that has ffmpeg
        return None
    found = shutil.which("ffmpeg")
    if not found:
        try:
            import imageio_ffmpeg
            found = imageio_ffmpeg.get_ffmpeg_exe()
        except (ImportError, RuntimeError):
            return None
    return found


def _turn(rotation):
    """The filters the ffmpeg command line puts first for a video stored turned (a phone video filmed upright)."""
    r = -round(rotation or 0) % 360
    return {90: ["transpose=clock"], 180: ["hflip", "vflip"], 270: ["transpose=cclock"]}.get(r, [])


def av_frames(src, chain, limit):
    """Without ffmpeg: rgb24 frames (numpy) of the first video stream through the same filters, with PyAV."""
    import av
    with av.open(src) as c:
        s = c.streams.video[0]
        s.thread_type = "AUTO"
        g, given = None, 0
        for frame in c.decode(s):
            if g is None:
                sar = s.codec_context.sample_aspect_ratio or s.sample_aspect_ratio or Fraction(1)
                g = av.filter.Graph()
                steps = [g.add("buffer", video_size=f"{frame.width}x{frame.height}", pix_fmt=frame.format.name,
                               time_base=str(s.time_base), pixel_aspect=f"{sar.numerator}/{sar.denominator}")]
                for f in _turn(frame.rotation) + chain + ["format=rgb24"]:
                    name, _, args = f.partition("=")
                    steps.append(g.add(name, args or None))
                steps.append(g.add("buffersink"))
                g.link_nodes(*steps).configure()
            g.vpush(frame)
            while given < limit:
                try:
                    out = g.vpull()
                except (BlockingIOError, EOFError):
                    break
                given += 1
                yield out.to_ndarray(format="rgb24")
            if given >= limit:
                return
        if g is not None:
            g.vpush(None)                                     # the end: fps=...:eof_action=round gives its last frames
            while given < limit:
                try:
                    out = g.vpull()
                except (BlockingIOError, EOFError):
                    break
                given += 1
                yield out.to_ndarray(format="rgb24")


def av_sound(src):
    """Without ffmpeg: the first sound stream as 48 kHz stereo float32 bytes, with PyAV (b"" if there is none)."""
    import av
    parts = []
    with av.open(src) as c:
        if not c.streams.audio:
            return b""
        s = c.streams.audio[0]
        r = av.AudioResampler(format="flt", layout="stereo", rate=48000)
        try:
            for frame in c.decode(s):
                frame.pts = None                              # asetpts=PTS-STARTPTS: the sound starts at 0
                parts += [x.to_ndarray().tobytes() for x in r.resample(frame)]
            parts += [x.to_ndarray().tobytes() for x in r.resample(None)]
        except av.error.FFmpegError:                          # a broken end: keep what was read, as ffmpeg does
            pass
    return b"".join(parts)


def av_write(path, frames):
    """Without ffmpeg: frames (uint8 [T,H,W,3]) to a lossless file, the same codec as the ffmpeg command, with PyAV."""
    import av
    with av.open(path, "w", format="matroska") as c:
        s = c.add_stream("libx264rgb", rate=FPS, options={"qp": "0", "preset": "ultrafast"})
        s.width, s.height, s.pix_fmt = frames.shape[2], frames.shape[1], "rgb24"
        for x in frames:
            for p in s.encode(av.VideoFrame.from_ndarray(np.ascontiguousarray(x), format="rgb24")):
                c.mux(p)
        for p in s.encode():
            c.mux(p)


def shown_size(src):
    """The size a player shows: a phone video filmed upright is stored lying down with a note to turn it."""
    if ffmpeg() is None:
        try:
            first = next(av_frames(src, ["scale=iw*sar:ih", "setsar=1"], 1))
        except StopIteration:
            raise ValueError("The video could not be read.") from None
        return first.shape[1], first.shape[0]
    raw = subprocess.run([ffmpeg(), "-v", "error", "-nostdin", "-i", src, "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=iw*sar:ih,setsar=1",
                          "-f", "image2pipe", "-c:v", "ppm", "-"], capture_output=True).stdout
    head = raw[:64].split()
    if len(head) < 3 or head[0] != b"P6":
        raise ValueError("The video could not be read (ffmpeg).")
    return int(head[1]), int(head[2])


def canvas(width, height, pixels):
    """The size (in steps of 32) closest to the video's shape within the pixel budget."""
    if width * height <= pixels and width % 32 == 0 and height % 32 == 0:
        return width, height
    r = width / height
    w0, h0 = (pixels * r) ** 0.5, (pixels / r) ** 0.5
    sizes = [(w, h) for w in range(32, 4096, 32) for h in range(32, 4096, 32) if w * h <= pixels and abs(w - w0) < 96 and abs(h - h0) < 96]
    return min(sizes, key=lambda s: (math.log(s[0] / w0) ** 2 + math.log(s[1] / h0) ** 2, -s[0] * s[1]))


def read(video, size="768", seconds=0.0):
    """VIDEO -> Clip at 24 fps on H3's canvas (scaled, then a small centred crop; never stretched)."""
    with tempfile.TemporaryDirectory(prefix="modeljutsu_") as d:
        src = video.get_stream_source()
        start, length = video.get_active_trim_window()
        if not isinstance(src, str) or start or length or video.get_active_crop_rect():
            src = os.path.join(d, "source.mkv")
            video.save_to(src)
        width, height = shown_size(src)
        w, h = canvas(width, height, PIXELS[size])
        scale = max(w / width, h / height)
        sw, sh = max(w, math.ceil(width * scale - 1e-6)), max(h, math.ceil(height * scale - 1e-6))
        limit = min(MAX_FRAMES, round(seconds * FPS)) if seconds > 0 else MAX_FRAMES
        chain = ["setpts=PTS-STARTPTS", f"fps={FPS}:round=near:eof_action=round", f"scale={sw}:{sh}:flags=lanczos", "setsar=1", f"crop={w}:{h}"]
        out, one = [], w * h * 3
        if ffmpeg() is None:
            second = []
            for x in av_frames(src, chain, limit):
                second.append(x)
                if len(second) == 24:                         # a second at a time
                    out.append(torch.from_numpy(np.stack(second)))
                    second = []
            if second:
                out.append(torch.from_numpy(np.stack(second)))
            if not out:
                raise ValueError("The video could not be read.")
        else:
            p = subprocess.Popen([ffmpeg(), "-v", "error", "-nostdin", "-i", src, "-map", "0:v:0", "-vf", ",".join(chain),
                                  "-frames:v", str(limit), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], stdout=subprocess.PIPE)
            while True:
                b = p.stdout.read(one * 24)                   # a second at a time
                if not b:
                    break
                out.append(torch.from_numpy(np.frombuffer(b[:len(b) // one * one], np.uint8).reshape(-1, h, w, 3).copy()))
            if p.wait() or not out:
                raise ValueError("The video could not be read (ffmpeg).")
        frames = torch.empty((sum(len(x) for x in out), h, w, 3), dtype=torch.uint8)
        k = 0
        while out:                                            # freed as it is copied: never two whole clips in RAM
            x = out.pop(0)
            frames[k:k + len(x)] = x
            k += len(x)
        raw = av_sound(src) if ffmpeg() is None else subprocess.run(
            [ffmpeg(), "-v", "error", "-nostdin", "-i", src, "-map", "0:a:0?", "-af", "asetpts=PTS-STARTPTS",
             "-ac", "2", "-ar", "48000", "-f", "f32le", "-"], capture_output=True).stdout
    need = round(len(frames) / FPS * 48000)
    wave = np.zeros((need, 2), np.float32)                    # no sound: silence
    a = np.frombuffer(raw[:len(raw) // 8 * 8], np.float32).reshape(-1, 2)[:need]
    wave[:len(a)] = a
    return Clip(Frames(frames), {"waveform": torch.from_numpy(wave.T.copy())[None], "sample_rate": 48000})


def sound(audio, a, b):
    """The sound of frames a..b-1 (silence past the end)."""
    r = int(audio["sample_rate"])
    i, j = round(a * r / FPS), round(b * r / FPS)
    wave = audio["waveform"][..., i:j]
    return {"sample_rate": r, "waveform": torch.nn.functional.pad(wave, (0, j - i - wave.shape[-1]))}


def hold(x, length):
    """[T,...] made `length` frames long by holding the last frame."""
    return x if len(x) >= length else torch.cat((x, x[-1:].expand(length - len(x), *x.shape[1:])))



def longer(x, length, shot=None):
    """[T,...] made `length` frames long at the end of a clip: it goes on backwards (inside its last
    shot, `shot` frames long). H3 needs moving frames there: with a frozen
    last frame it was 17 frames late for the last second (4 Dec)."""
    n = len(x)
    if n >= length:
        return x
    a = max(0, n - (shot or n))                               # the last shot = frames a..n-1
    if n - a < 2:
        return hold(x, length)
    back_and_there = list(range(n - 2, a, -1)) + list(range(a, n))
    return x[list(range(n)) + [back_and_there[i % len(back_and_there)] for i in range(length - n)]]


def free():
    """Everything off the card. ComfyUI does the last three lines after every node; a node that makes many pieces has to do them
    itself, or the card fills up a little more with each piece (3 Dec: out of memory at piece 6)."""
    import comfy.memory_management
    import comfy.model_management as mm
    mm.unload_all_models()
    gc.collect()
    if getattr(comfy.memory_management, "aimdo_enabled", False):
        import comfy.model_prefetch
        import comfy_aimdo.model_vbar
        comfy.model_prefetch.cleanup_prefetch_queues()
        mm.reset_cast_buffers()
        comfy_aimdo.model_vbar.vbars_reset_watermark_limits()
    mm.soft_empty_cache(True)
