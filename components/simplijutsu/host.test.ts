import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/vendor/simplijutsu/locales/en.json";
import * as contract from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import { MODE_ORDER, MODES } from "@/vendor/simplijutsu/src/editor/model/modes.mjs";
import { sizeFor } from "@/vendor/simplijutsu/src/editor/model/selectors.mjs";
import type { StudioEngine } from "./engine";
import { createHost, requestFor } from "./host";
import { SWITCHED_OFF } from "@/lib/simplijutsu/config";
import { RECIPES, sizeOf } from "./recipes";
import { savedSession } from "./server-engine";
import { createSimulatedEngine } from "./simulated-engine";
import { createTexts } from "./texts";

const input = (mode: string, pictures: string[]): contract.RunInput => ({
  mode, recipeId: mode, clip: { path: "clip", start: 1, seconds: 5, width: 720, height: 1280, hasAudio: true },
  pictures: pictures.map(path => ({ path })), sentence: "the woman", switches: {}, removeBackground: true, size: 4, quality: null, seed: null,
});

describe("the studio host", () => {
  let engine: StudioEngine;
  beforeEach(() => {
    vi.useFakeTimers();
    engine = createSimulatedEngine({ runMs: 2_000 });
  });
  afterEach(() => { engine.dispose(); vi.useRealTimers(); });

  it("answers their whole contract", () => {
    expect(() => contract.assertHost(createHost(engine, () => {}))).not.toThrow();
  });

  it("shows every function but the ones switched off, even after an older visit", () => {
    expect(MODE_ORDER).toEqual(Object.keys(MODES).filter(mode => !SWITCHED_OFF.includes(mode)));
    expect(savedSession(null)).toBeNull();
    expect(savedSession('{"mode":"motion","takes":[1]}')).toEqual({ mode: "motion", takes: [1] });
    const old = savedSession('{"mode":"restyle","screen":"takes","takes":[1]}');
    expect(old).toEqual({ mode: "people", screen: "takes", takes: [1] });
  });

  it("knows the four functions with their own lengths and parts", () => {
    expect(RECIPES.map(recipe => recipe.mode)).toEqual(Object.keys(MODES));
    expect(RECIPES.map(recipe => recipe.range.max)).toEqual([30, 30, 10, 30]);
    // From 4 to 30 s, as @simpligen/workflow-core 0.4.2 plans it.
    const parts = Array.from({ length: 27 }, (_, i) => RECIPES[0].passesFor(i + 4)).join("");
    expect(parts).toBe("111111222233333444445555566");
    expect(RECIPES[2].passesFor(10)).toBe(1);
    expect(RECIPES.map(recipe => sizeOf(recipe, recipe.defaultSize))).toEqual(["768p", "768p", "704p", "768p"]);
  });

  it("never carries a size of Style into another function, nor the other way", () => {
    const [people, things, style, motion] = RECIPES;
    const numbers = (recipe: typeof people) => recipe.sizes.map(size => size.index);
    expect(numbers(style).filter(n => numbers(people).includes(n))).toEqual([]);
    const at = (recipe: typeof people, size: number) => sizeOf(recipe, sizeFor({ settings: { size } }, recipe));
    for (const recipe of [people, things, motion]) expect(at(recipe, numbers(style)[1])).toBe("768p");
    expect(at(style, numbers(style)[0])).toBe("512p");
    expect(at(style, numbers(people)[1])).toBe("704p");
  });

  it("sends the chosen pictures and nothing else", () => {
    const one = requestFor(input("people", ["a/luz.png"]));
    expect(one).toMatchObject({ mode: "people", pictures: ["a/luz.png"], size: "768p", clip: { path: "clip", start: 1, seconds: 5 }, removeBackground: true });
    expect(requestFor(input("people", ["a", "b"])).pictures).toEqual(["a", "b"]);
  });

  it("follows the parts of a long clip", async () => {
    const long = input("things", ["a"]); long.clip.seconds = 12;
    const id = await engine.start(requestFor(long));
    vi.advanceTimersByTime(1_200);
    expect(engine.getRun(id)).toMatchObject({ pass: 2, passes: 2, status: "running" });
  });

  it("simulates a run to its end, giving back the clip", async () => {
    const id = await engine.start(requestFor(input("things", ["a"])));
    expect(engine.getRun(id)?.status).toBe("queued");
    expect(engine.getRun(id)).toBe(engine.getRun(id));
    vi.advanceTimersByTime(800);
    expect(engine.getRun(id)).toMatchObject({ status: "running", pass: 1, chunkProgress: 40, cancellable: true });
    vi.advanceTimersByTime(2_000);
    expect(engine.getRun(id)).toMatchObject({ status: "done", resultPath: "clip" });
  });

  it("stops a cancelled run for good", async () => {
    const id = await engine.start(requestFor(input("things", ["a"])));
    await engine.cancel(id);
    vi.advanceTimersByTime(5_000);
    expect(engine.getRun(id)?.status).toBe("cancelled");
  });
});

describe("the studio texts", () => {
  const keys = (value: object, prefix = ""): string[] => Object.entries(value).flatMap(([key, child]) => typeof child === "object" ? keys(child, `${prefix}${key}.`) : [`${prefix}${key}`]);
  const elsewhere = /^(comfy|version)\./;

  it.each([true, false])("never name the original product nor the person's PC (simulated: %s)", simulated => {
    const t = createTexts(simulated);
    const wrong = keys(en).filter(key => !elsewhere.test(key) && /SimpliJutsu|SimpliGen|ComfyUI|\bPC\b|Galerie/.test(t(key)));
    expect(wrong).toEqual([]);
  });

  it("speak French and fill in values", () => {
    const t = createTexts(true);
    expect(t("panel.clipRange", "", { min: 4, max: 30 })).toMatch(/4.*30 s/);
    expect(t("takes.keep")).toBe("Conserver");
    expect(t("unknown.key", "fallback")).toBe("fallback");
  });
});
