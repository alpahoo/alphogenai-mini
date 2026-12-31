# Studio Remplacer (admin only)

**"Style" is switched off** (owner's choice, 31 Dec 2026, to be replaced later): 2 renders of 2 started on the sent picture instead of the clip.
No tab, no card, and the server refuses it; the engine keeps it. To bring it back: `SWITCHED_OFF` in `lib/simplijutsu/config.ts`,
the `modes.mjs` change in `tools/sync-simplijutsu.mjs` (then run it), and the card columns in `studio.css`.

`/admin/studio/replace`: SimpliJutsu's own page and engine (person, thing, style, motion), on our server and our GPU.
Closed by default: without `COMFY_SIMPLIJUTSU_ENABLED=true` the page is a simulation, with no render and no cost.

- **Page**: `vendor/simplijutsu` (theirs, unchanged but for the listed edits) and `components/simplijutsu` (ours).
- **Routes**: `app/api/admin/simplijutsu` (upload links, private files, start, follow, cancel). Fields only, never a graph.
- **Engine**: `modal_app/simplijutsu_app.py`. Their code drives each render, so the tab can be closed.
- **Database**: `supabase/migrations/20261231_simplijutsu.sql` (closed gate, admission, progress, cancellation, spending).

One press = one render: the same key never starts a second one, and an unclear start is cancelled. Cancelling marks the run
at once; the engine checks every 3 s and stops the GPU. Seconds already used are counted.
Prices are estimates from GPU seconds. Measured for 5 s: "Objet" at 608p, 768p and 1088p, "Personne" at 480p and 768p, "Mouvement" at 768p, "Style" at 704p; and "Personne" at 768p for 10 s (29 and 30 Dec 2026).
"Personne" runs their graph, weights and pictures unchanged. At 480p, 2 renders of 3 replaced the person (face only close to the
picture); the third, a close shot, kept the source face. At 768p, 2 of 3 kept it (the first with settings since removed);
the third replaced the person, with the best face so far: waist-up clip, full-length picture, face from the front as second view.
"Mouvement" at 768p: 3 of 3 worked; the eyes kept their colour with a picture from the front and the colour written in the sentence.
The third was a speaking clip: the lips followed the voice frame by frame (picture in the same pose as the clip).
"Personne" at 768p for 10 s (one render): no visible join; the video lasts 9.4 s, their planner shares 22 frames between two parts and the end is dropped.
"Style" at 704p (one render): the first picture was the sent one, then another woman: it did not keep the person.
By their guide, "Style" repaints the first frame in the look of the picture (Qwen Image 2.1), then LTX 2.3 follows the depth of the clip: for a new style, place or kind of character, with a few words. It promises no exact face. It starts at 704p by the owner's choice (theirs at 512p).
Their editor keeps one size number for all functions: "Style" has its own numbers (`recipes.ts`), or 704p there became 544p elsewhere.
In "Personne", a source face that is large in the frame may be the cause: not proven. The page starts at 768p by the owner's choice (theirs starts
at 480p), every size stays available, and "Personne" shows this advice.
Files: 60 MB each (bucket limit). Sent files stay in private storage after a render is deleted, as for Model Jutsu.

## Opening it, in this order

1. Apply the migration (before the site is updated).
2. `H3_MODAL_REGION=eu modal deploy -m modal_app.simplijutsu_app --env comfy-admin`.
3. Merge the site, then on Vercel: `SIMPLIJUTSU_DISPATCH_URL` (address of `alphogenai-simplijutsu-site`) and
   `COMFY_SIMPLIJUTSU_ENABLED=true`. `MODELJUTSU_DISPATCH_SECRET` is reused.
4. On the gate `simplijutsu-video@1`: authorized account and licence confirmation. End date, number of renders and alert are
   then set on the page.

## Licences

Code: Apache 2.0 (`vendor/simplijutsu/LICENSE`). Motion (BFS Motion Transfer): no hosted service, even free, so administrators only.
Style (Qwen Image 2.1): no commercial use, tests only. MiniMax H3: ASTUCA's own licence.
