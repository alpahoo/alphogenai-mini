import type { Recipe } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import { MODES } from "@/vendor/simplijutsu/src/editor/model/modes.mjs";
import type { StudioMode } from "./engine";

const H3_SIZES = ["480p", "544p", "608p", "672p", "768p (conseillé)", "928p", "1088p (déconseillé)"];
const LTX_SIZES = ["512p", "704p"];

/** Minutes of render measured on our H100 on 29 December 2026 (Swap a Thing, 5 s), by size. Others are unknown. */
const MEASURED_MINUTES: Record<string, number> = { "608p": 1.9, "768p": 2.7, "1088p": 6.4 };

const recipe = (mode: StudioMode, sizes: string[], defaultSize: number, credit: string): Recipe => ({
  mode, id: mode, name: MODES[mode].fallbackLabel, range: MODES[mode].range, slots: MODES[mode].slots.length,
  sizes: sizes.map((label, index) => ({ index, label })), defaultSize, qualities: null, credit,
  sound: mode === "restyle" ? "new" : "kept",
  // 5 seconds at most: always one pass, so no join to hide.
  passesFor: () => 1,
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

export const measuredMinutes = (mode: string, size: string) => mode === "things" ? MEASURED_MINUTES[size] ?? null : null;
