# Model Jutsu admin runtime

This is an isolated, admin-only integration of the tested Model Jutsu workflow.

- UI: `/admin/studio/modeljutsu`
- Modal module: `modal_app/modeljutsu_app.py`
- Custom nodes: `modal_app/modeljutsu/ComfyUI-ModelJutsu`
- ComfyUI: `v0.50.0`
- GPU: H100
- Duration guard: 1–10 seconds
- Resolution guard: 480 or 768
- Dispatch endpoint: `https://alpahoo-comfy-admin--alphagenai-modeljutsu-dispatch.us-east.modal.run`

The runtime is deliberately not imported by the existing `alphogenai-comfy`
application. It uses the filtered `alphogenai-comfy-models` volume read-only
and the dedicated Modal app name `alphogenai-modeljutsu`.

Before enabling it in the SaaS, the remaining activation is intentionally explicit:

1. Add a dedicated `modeljutsu-video@1` runtime gate/migration.
2. Set `MODELJUTSU_DISPATCH_URL` to the endpoint above and keep
   `COMFY_MODELJUTSU_ENABLED=false` until the owner approves the first GPU run.

The Model Jutsu input bucket is `modeljutsu-inputs`; the shared `references`
bucket remains image-only. No GPU generation is part of the repository change.

## Access and spending

The authorized administrator manages these on the page itself (`/api/admin/modeljutsu/access`): on/off, end date, number of
runs or no limit, and a monthly alert. No budget blocks a run. Spending is estimated from GPU seconds
(`MODELJUTSU_USD_PER_SECOND`); the Modal invoice stays the reference. The account, licence check, one render at a time and
time limits (540 s up to 5 s of video, 1200 s above) are not editable there.

Release order: migration `20261228_modeljutsu_admin_controls.sql`, then the engine, then the site.

## Limits, delivery and deployment

- 1 character, 1 portrait plus its automatic face crop, 1–10 seconds. Big face and Small Faces are always off:
  they need a face model whose licence excludes commercial use.
- Without prompt maker the text is used as is and must contain the sections `subject_definitions:`, `summary:`,
  `retention_analysis:` and `detailed_description:`; the site refuses it otherwise.
- A clip longer than 5.2 s is made in pieces, each going on from the last. Up to 5 s per render is advised: no 10 s render was
  fully right. With a time on every gesture in the text, the source person was not replaced (three renders, 27 December 2026).
  The text H3 was given is printed in the private Modal log between `modeljutsu_prompt_begin` and `modeljutsu_prompt_end`.
- At size 768, a clip under 80% of the 1-megapixel budget (for example 480x832) is enlarged before the render: the
  nodes never scale up by themselves.
- Source videos go straight to the private `modeljutsu-inputs` bucket through a one-time link.
- Deploy as a module so the shared delivery code is packaged:
  `modal deploy --env comfy-admin -m modal_app.modeljutsu_app`
- Before any paid run after a change to the runtime, prove the delivery without GPU:
  `modal run --env comfy-admin -m modal_app.modeljutsu_delivery_probe`
