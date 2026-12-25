# Model Jutsu admin runtime

This is an isolated, admin-only integration of the tested Model Jutsu workflow.

- UI: `/admin/studio/modeljutsu`
- Modal module: `modal_app/modeljutsu_app.py`
- Custom nodes: `modal_app/modeljutsu/ComfyUI-ModelJutsu`
- ComfyUI: `v0.50.0`
- GPU: H100
- Duration guard: 1–10 seconds
- Resolution guard: 480 or 768
- Dispatch endpoint: `https://alpahoo-comfy-admin--alphogenai-modeljutsu-dispatch.us-east.modal.run`

The runtime is deliberately not imported by the existing `alphogenai-comfy`
application. It uses the filtered `alphogenai-comfy-models` volume read-only
and the dedicated Modal app name `alphogenai-modeljutsu`.

Before enabling it in the SaaS, the remaining activation is intentionally explicit:

1. Add a dedicated `modeljutsu-video@1` runtime gate/migration.
2. Set `MODELJUTSU_DISPATCH_URL` to the endpoint above and keep
   `COMFY_MODELJUTSU_ENABLED=false` until the owner approves the first GPU run.

The Model Jutsu input bucket is `modeljutsu-inputs`; the shared `references`
bucket remains image-only. No GPU generation is part of the repository change.
