# Viggle Remake (admin only)

`/admin/studio/remake` replaces one person in a 4 to 10 s single-shot video. No ComfyUI screen is involved.

1. **Prepare** (free, Modal CPU): clip at 24 fps, 480x832 or 832x480, contact sheet, photos.
2. **Describe** (Research LLM gateway): draft texts, always editable.
3. **Repaint** 1 to 4 key frames, one picture per press. Metaso `MiniMax-H3-Image` (20 free pictures per account) or
   MuAPI GPT Image 2 (billed), or `MiniMax-H3-Image` on our own Modal GPU: all the key frames in one start, 10 minutes at
   most, followed with the renders. Usual cost not measured yet. No automatic switch to the paid one. An unclear answer is `uncertain` and never resent.
   The picture is put back on the background of the source; the administrator approves each one.
4. **Render** (H100, about $0.42 for 10 s, 15 minutes at most) and follow-up in the Studio.

Code: `lib/remake`, `app/api/admin/remake`, `lib/comfy/remake.ts`, `modal_app/remake_app.py`, `modal_app/remake/`.
Model Jutsu is a separate Modal app and is not changed.

## MiniMax-H3-Image licence

It is not the MiniMax H3 licence. The Community License of 10 November 2026 excludes the European Union unless MiniMax
agrees in writing. `REMAKE_MODAL_IMAGES_ENABLED` therefore stays `false` until the owner decides.
Extra weights: `minimax_h3_image_pruned_int8_convrot` (21 GB) and `minimax_h3_image_vae_fp16` (1.2 GB).

## Opening it

1. Apply `supabase/migrations/20261230_viggle_remake.sql` (creates a closed gate).
2. Add `viggle_remake_swap_pruned_int8_convrot.safetensors` (21 GB) to the model volume with `prepare_models`, run `check`,
   then deploy `modal_app/remake_app.py`.
3. Vercel: `REMAKE_DISPATCH_URL` (address of `alphogenai-remake-site`), `COMFY_REMAKE_ENABLED=true`. Reused:
   `MODELJUTSU_DISPATCH_SECRET`, `METASO_API_KEY`, `MUAPI_API_KEY`, `RESEARCH_LLM_GATEWAY_URL`, `RESEARCH_LLM_SERVICE_TOKEN`.
4. Authorize the administrator account and the licence on the gate, then set the end date on the page.

Weights: MiniMax H3 Community License. Nodes: Apache 2.0 (`modal_app/remake/ComfyUI-Viggle-Remake/LICENSE-CODE`).
The page must keep the names "MiniMax H3" and "Powered by Viggle Remake".
