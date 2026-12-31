/** Studio Remplacer: limits, price and messages. Used by the page and the server: no server module here. */
import { ACCESS_ENGINES } from "@/lib/comfy/access-engines";

export const SIMPLIJUTSU_RUNTIME = "simplijutsu-video@1";
export type StudioMode = "people" | "things" | "restyle" | "motion";
/** Switched off by the owner on 31 December 2026: "Style" did not follow the clip's first picture in 2 renders of 2.
 *  Its tab and card are left out by tools/sync-simplijutsu.mjs. Old Style renders stay in the history. */
export const SWITCHED_OFF: readonly string[] = ["restyle"];

/** What a render needs, as fields the server can check: never a graph. */
export type RenderRequest = {
  mode: StudioMode;
  clip: { path: string; start: number; seconds: number };
  pictures: string[];
  sentence: string;
  size: string;
  /** A long clip is rendered in several parts, then joined. */
  parts: number;
  removeBackground: boolean;
  greenScreen: boolean;
};

const H3_SIZES = ["480p", "544p", "608p", "672p", "768p", "928p", "1088p"];
/** The same limits as the engine (modal_app/simplijutsu/jobs.py) and as SimpliJutsu's page. */
export const LIMITS: Record<StudioMode, { longest: number; pictures: number; sizes: string[] }> = {
  people: { longest: 30, pictures: 2, sizes: H3_SIZES },
  things: { longest: 30, pictures: 2, sizes: H3_SIZES },
  restyle: { longest: 10, pictures: 1, sizes: ["512p", "704p"] },
  motion: { longest: 30, pictures: 1, sizes: H3_SIZES },
};
export const MIN_SECONDS = 4;

/** The clip lengths, in seconds, from which their chain (5 s scenes, 22 shared frames) needs one more part.
 *  Read from their own planner, @simpligen/workflow-core 0.4.2: up to 9 s is a single part. */
const PART_STARTS = [10, 14, 19, 24, 29];
export const partsFor = (mode: StudioMode, seconds: number) => mode === "restyle" ? 1 : 1 + PART_STARTS.filter(start => seconds >= start).length;
export const MAX_SENTENCE = 3000;

/** Private storage: the bucket refuses anything else, and anything heavier. */
export const FILE_TYPES: Record<string, string> = {
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp",
};
export const MAX_FILE_BYTES = 60 * 1024 * 1024;

/** Seconds after which the engine stops a stuck render (jobs.py `time_limit`). */
export const timeLimit = (size: string, seconds: number) => 300 + Math.ceil((size === "928p" || size === "1088p" ? 130 : 60) * seconds);

/** GPU seconds for 5 s of video, "Objet", 29 December 2026. */
const MEASURED: Record<string, number> = { "608p": 115, "768p": 160, "1088p": 385 };
/** Between the measures, and for the other functions: an order of magnitude, never presented as a measure. */
const GUESSED: Record<string, number> = { "480p": 95, "512p": 70, "544p": 105, "672p": 135, "928p": 260 };
/** GPU seconds for 5 s of video, "Personne", 29 and 30 December 2026. */
const PERSON_MEASURED: Record<string, number> = { "480p": 100, "768p": 184 };
/** "Personne" against "Objet" at 768p, for the sizes not measured: a guess. */
const PERSON_SHARE = 184 / 160;
/** GPU seconds for 5 s of video, "Mouvement", 30 December 2026. */
const MOTION_MEASURED: Record<string, number> = { "768p": 257 };
/** "Mouvement" against "Objet" at 768p, for the sizes not measured: a guess. */
const MOTION_SHARE = 257 / 160;
/** GPU seconds for 5 s of video, "Style", 30 December 2026. */
const STYLE_MEASURED: Record<string, number> = { "704p": 101 };
/** GPU seconds each extra part adds: "Personne", 768p, 10 s took 417 s on 30 December 2026, against 308 s for its length alone. */
const JOIN_SECONDS = 109;
/** Loading the model does not depend on the clip; its share of the measures is itself a guess. */
const LOADING_SECONDS = 60;

export type Estimate = { seconds: number; usd: number; maxUsd: number; measured: boolean };
export function estimateRender(mode: StudioMode, size: string, clipSeconds: number): Estimate | null {
  const thing = MEASURED[size] ?? GUESSED[size] ?? STYLE_MEASURED[size];
  if (!thing) return null;
  const five = mode === "people" ? PERSON_MEASURED[size] ?? thing * PERSON_SHARE : mode === "motion" ? MOTION_MEASURED[size] ?? thing * MOTION_SHARE : thing;
  const measures = mode === "people" ? PERSON_MEASURED : mode === "motion" ? MOTION_MEASURED : mode === "things" ? MEASURED : STYLE_MEASURED;
  const { usdPerSecond } = ACCESS_ENGINES.simplijutsu;
  const seconds = Math.round(LOADING_SECONDS + (five - LOADING_SECONDS) * clipSeconds / 5 + JOIN_SECONDS * (partsFor(mode, clipSeconds) - 1));
  return {
    seconds, usd: seconds * usdPerSecond, maxUsd: timeLimit(size, clipSeconds) * usdPerSecond,
    measured: size in measures && Math.abs(clipSeconds - 5) < 0.05 || mode === "people" && size === "768p" && Math.abs(clipSeconds - 10) < 0.2,
  };
}

const FAILURES: Record<string, string> = {
  OOM: "Mémoire de la carte graphique insuffisante pour cette taille et cette durée.",
  GPU_START_TIMEOUT: "Aucune carte graphique libre chez Modal. Rien n'a été dépensé : réessaie plus tard.",
  GPU_EXECUTION_TIMEOUT: "Le rendu a dépassé la limite de sécurité et a été arrêté.",
  TIMEOUT: "Le rendu n'a pas répondu à temps et a été clos.",
  AUTHORIZATION_EXPIRED: "L'autorisation a expiré ou a été mise en pause avant le départ. Rien n'a été dépensé.",
  GPU_CANCELLATION_FAILED: "L'arrêt de la carte graphique n'a pas été confirmé : vérifie sur Modal.",
};
export const failureText = (code: string | null) => FAILURES[code ?? ""] ?? "Le rendu a échoué.";

/** Where a run is, as the page reads it. */
export type RunView = {
  id: string; status: "queued" | "running" | "done" | "failed" | "cancelled" | "expired";
  progress: { part: number; parts: number; percent: number } | null;
  error_code: string | null; created_at: string; elapsed_ms: number;
};
