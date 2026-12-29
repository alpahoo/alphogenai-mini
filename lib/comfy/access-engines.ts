// Imported by the browser: no server module here.
/**
 * GPU engines whose access the authorized administrator manages from the site.
 * `usdPerSecond`: estimated Modal cost per second of `generation_seconds`, from the Modal invoices. Modal publishes
 * the real cost later, so the live figures are always shown as estimates.
 * - Model Jutsu, 26 Dec 2026: $0.70 for 273 s, $0.91 for 356 s;
 * - MiniMax H3, 20 Nov to 11 Dec 2026: $0.19 for 117 s, $0.51 for 323 s, $0.15 for 93 s;
 * - Viggle Remake, 28 Dec 2026: same H100 machine as Model Jutsu, $0.42 for 163 s (not yet read on an invoice);
 * - Studio Remplacer: same H100 machine, same rate until an invoice says otherwise;
 * - MOSS, 10 Nov 2026 (one image on H100): $0.06 for 41 s.
 */
export const ACCESS_ENGINES = {
  "modeljutsu": { label: "Model Jutsu", runtime: "modeljutsu-video@1", usdPerSecond: 0.0026, page: "/admin/studio/modeljutsu" },
  "viggle-remake": { label: "Viggle Remake", runtime: "viggle-remake@1", usdPerSecond: 0.0026, page: "/admin/studio/remake" },
  "simplijutsu": { label: "Studio Remplacer", runtime: "simplijutsu-video@1", usdPerSecond: 0.0026, page: "/admin/studio/replace" },
  "minimax-h3": { label: "MiniMax H3", runtime: "h3-video@1", usdPerSecond: 0.0016, page: "/admin/studio?model=minimax-h3" },
  "moss-image": { label: "MOSS", runtime: "moss-image@1", usdPerSecond: 0.0015, page: "/admin/studio?model=moss-image" },
} as const;
export type AccessSlug = keyof typeof ACCESS_ENGINES;
export const accessSlug = (value: string | null): AccessSlug | null =>
  value !== null && Object.hasOwn(ACCESS_ENGINES, value) ? (value as AccessSlug) : null;
