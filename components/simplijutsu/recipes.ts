import type { Recipe } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import { MODES } from "@/vendor/simplijutsu/src/editor/model/modes.mjs";
import { partsFor, type StudioMode } from "@/lib/simplijutsu/config";

/** Their sizes. They start at the smallest; ours start at 768p, and 704p for Style, by the owner's choice. */
const H3_SIZES = ["480p", "544p", "608p", "672p", "768p", "928p", "1088p (déconseillé)"];
const LTX_SIZES = ["512p", "704p"];
const START_SIZES = ["768p", "704p"];

/** Their editor keeps one size number for all four functions: Style has its own numbers,
 *  otherwise 704p chosen there becomes 544p in the others. */
const LTX_FIRST = 100;

const recipe = (mode: StudioMode, sizes: string[], credit: string, first = 0): Recipe => ({
  mode, id: mode, name: MODES[mode].fallbackLabel, range: MODES[mode].range, slots: MODES[mode].slots.length,
  sizes: sizes.map((label, index) => ({ index: first + index, label })), defaultSize: first + sizes.findIndex(size => START_SIZES.includes(size)), qualities: null, credit,
  sound: mode === "restyle" ? "new" : "kept",
  passesFor: seconds => partsFor(mode, seconds),
  cloud: false, ready: true,
});

export const RECIPES: Recipe[] = [
  recipe("people", H3_SIZES, "MiniMax H3"),
  recipe("things", H3_SIZES, "MiniMax H3"),
  recipe("restyle", LTX_SIZES, "LTX 2.3", LTX_FIRST),
  recipe("motion", H3_SIZES, "MiniMax H3"),
];

/** "1088p (déconseillé)" → "1088p". */
export const sizeOf = (recipe: Recipe | undefined, index: number) => recipe?.sizes.find(size => size.index === index)?.label.split(" ")[0] ?? "";
