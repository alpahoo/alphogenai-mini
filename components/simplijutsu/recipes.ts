import type { Recipe } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import { MODES } from "@/vendor/simplijutsu/src/editor/model/modes.mjs";
import type { StudioMode } from "@/lib/simplijutsu/config";

/** Their sizes. They start at 480p; ours starts at 768p, by the owner's choice. */
const H3_SIZES = ["480p", "544p", "608p", "672p", "768p", "928p", "1088p (déconseillé)"];
const LTX_SIZES = ["512p", "704p"];

/** The clip lengths, in seconds, from which their chain (5 s scenes, 22 shared frames) needs one more part.
 *  Read from their own planner, @simpligen/workflow-core 0.4.2: up to 9 s is a single part. */
const PART_STARTS = [10, 14, 19, 24, 29];
const chainedParts = (seconds: number) => 1 + PART_STARTS.filter(start => seconds >= start).length;

const recipe = (mode: StudioMode, sizes: string[], credit: string): Recipe => ({
  mode, id: mode, name: MODES[mode].fallbackLabel, range: MODES[mode].range, slots: MODES[mode].slots.length,
  sizes: sizes.map((label, index) => ({ index, label })), defaultSize: Math.max(0, sizes.indexOf("768p")), qualities: null, credit,
  sound: mode === "restyle" ? "new" : "kept",
  passesFor: mode === "restyle" ? () => 1 : chainedParts,
  cloud: false, ready: true,
});

export const RECIPES: Recipe[] = [
  recipe("people", H3_SIZES, "MiniMax H3"),
  recipe("things", H3_SIZES, "MiniMax H3"),
  recipe("restyle", LTX_SIZES, "LTX 2.3"),
  recipe("motion", H3_SIZES, "MiniMax H3"),
];

/** "1088p (déconseillé)" → "1088p". */
export const sizeOf = (recipe: Recipe | undefined, index: number) => recipe?.sizes.find(size => size.index === index)?.label.split(" ")[0] ?? "";
