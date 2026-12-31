# SimpliJutsu

Copy of the page of https://github.com/SimpliGen/SimpliJutsu, commit 8d378eed15b23cd88612bc16cbffd9ee15f321c8.
Copyright 2026 SimpliGen, Apache License 2.0 (LICENSE). Their name and logo are not covered by the licence.

Do not edit these files: run `node tools/sync-simplijutsu.mjs <checkout>`. Changed files:

- `src/host/slots.css`: without the two rules on html, body and #root, which would restyle the whole site.
- `src/editor/model/modes.mjs`: `restyle` is out of MODE_ORDER: "Style" is switched off (SWITCHED_OFF in lib/simplijutsu/config.ts).
- `guides.json`: their `guides/*.md`, word for word, in one file.
