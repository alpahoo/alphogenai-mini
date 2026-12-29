"""Free rehearsal, loaded in ComfyUI by `simplijutsu_app::check` only, never in a render.

The real graphs run on real files, without a GPU: the loaders, the sampler and the picture decoder answer at once with
stand-ins, everything around them (files, sizes, hand-off between parts, sound, saving, joining) is the real thing.
"""
import torch
from aiohttp import web

import comfy.nested_tensor
import execution
import nodes
from comfy_api.latest import io
from comfy_extras.nodes_minimax_h3 import FRAME_PER_TOKEN
from server import PromptServer

NODE_CLASS_MAPPINGS = {}


class Clip:
    def tokenize(self, text, **_):
        return text

    def encode_from_tokens_scheduled(self, _tokens):
        return [[torch.zeros(1, 1, 8), {}]]


class Vae:
    audio_sample_rate = 32000

    def encode(self, data):
        if data.ndim == 3:  # sound: [B, L, C]
            return torch.zeros(1, 32, 2, max(1, data.shape[1] * 25 // self.audio_sample_rate))
        frames, steps = 0, 0
        while frames < data.shape[0]:
            frames += FRAME_PER_TOKEN[steps % 5]
            steps += 1
        return torch.zeros(1, 24, steps, data.shape[1] // 16, data.shape[2] // 16)


def sample(latent_image):
    noise = [torch.randn(t.shape, generator=torch.Generator().manual_seed(1)) for t in latent_image["samples"].tensors]
    out = {"samples": comfy.nested_tensor.NestedTensor(tuple(noise))}
    return out, out


def decode(samples):
    video = samples["samples"].tensors[0]
    frames = sum(FRAME_PER_TOKEN[i % 5] for i in range(video.shape[2]))
    return (torch.full((frames, video.shape[3] * 16, video.shape[4] * 16, 3), 0.5),)


def replace(name, answer):
    """Same inputs and outputs, so ComfyUI checks the graph as usual; only the work is replaced."""
    cls = nodes.NODE_CLASS_MAPPINGS[name]
    if hasattr(cls, "define_schema"):
        cls.execute = classmethod(lambda _cls, **inputs: io.NodeOutput(*answer(**inputs)))
    else:
        setattr(cls, cls.FUNCTION, lambda _self, **inputs: answer(**inputs))


replace("UNETLoader", lambda **_: ("model",))
replace("CLIPLoader", lambda **_: (Clip(),))
replace("VAELoader", lambda **_: (Vae(),))
replace("LoraLoaderModelOnly", lambda model, **_: (model,))
replace("VAEDecode", lambda samples, **_: decode(samples))
replace("BasicGuider", lambda **_: ("guider",))
replace("BasicScheduler", lambda **_: (torch.zeros(9),))
replace("SamplerCustomAdvanced", lambda latent_image, **_: sample(latent_image))


@PromptServer.instance.routes.post("/rehearsal/validate")
async def validate(request):
    """ComfyUI's own check of a graph (nodes, inputs, weights, files), without running it."""
    valid, error, _outputs, node_errors = await execution.validate_prompt("rehearsal", (await request.json())["prompt"], None)
    return web.json_response({"error": error, "node_errors": node_errors}, status=200 if valid else 400)
