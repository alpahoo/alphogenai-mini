import type { Recipe } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import { MODES } from "@/vendor/simplijutsu/src/editor/model/modes.mjs";
import type { StudioMode } from "./engine";

const H3_SIZES = ["480p", "544p", "608p", "672p", "768p (conseillé)", "928p", "1088p (déconseillé)"];
const LTX_SIZES = ["512p", "704p"];

/** The clip lengths, in seconds, from which their chain (5 s scenes, 22 shared frames) needs one more part.
 *  Read from their own planner, @simpligen/workflow-core 0.4.2: up to 9 s is a single part. */
const PART_STARTS = [10, 14, 19, 24, 29];
const chainedParts = (seconds: number) => 1 + PART_STARTS.filter(start => seconds >= start).length;

/** Minutes of render measured on our H100 on 29 December 2026 (Swap a Thing, 5 s), by size. Others are unknown. */
const MEASURED_MINUTES: Record<string, number> = { "608p": 1.9, "768p": 2.7, "1088p": 6.4 };

const recipe = (mode: StudioMode, sizes: string[], defaultSize: number, credit: string): Recipe => ({
  mode, id: mode, name: MODES[mode].fallbackLabel, range: MODES[mode].range, slots: MODES[mode].slots.length,
  sizes: sizes.map((label, index) => ({ index, label })), defaultSize, qualities: null, credit,
  sound: mode === "restyle" ? "new" : "kept",
  passesFor: mode === "restyle" ? () => 1 : chainedParts,
  cloud: false, ready: true,
});

export const RECIPES: Recipe[] = [
  recipe("people", H3_SIZES, 4, "MiniMax H3"),
  recipe("things", H3_SIZES, 4, "MiniMax H3"),
  recipe("restyle", LTX_SIZES, 0, "LTX 2.3"),
  recipe("motion", H3_SIZES, 4, "MiniMax H3"),
];

/** "768p (conseillé)" → "768p". */
export const sizeOf = (recipe: Recipe | undefined, index: number) => recipe?.sizes.find(size => size.index === index)?.label.split(" ")[0] ?? "";

/** Null where nothing was measured: other modes and sizes, and single parts longer than 5 s. Longer clips count one measure per part. */
export const estimatedMinutes = (recipe: Recipe, size: string, seconds: number) => {
  const parts = recipe.passesFor(seconds);
  const perPart = recipe.mode === "things" && (seconds <= 5 || parts > 1) ? MEASURED_MINUTES[size] : undefined;
  return perPart === undefined ? null : perPart * parts;
};
