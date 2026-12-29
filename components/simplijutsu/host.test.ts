import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/vendor/simplijutsu/locales/en.json";
import * as contract from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import { MODES } from "@/vendor/simplijutsu/src/editor/model/modes.mjs";
import type { StudioEngine } from "./engine";
import { createHost, requestFor } from "./host";
import { RECIPES, estimatedMinutes, sizeOf } from "./recipes";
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
    vi.stubGlobal("fetch", async () => new Response(new Blob(["portrait"], { type: "image/png" })));
    engine = createSimulatedEngine({ runMs: 2_000 });
  });
  afterEach(() => { engine.dispose(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("answers their whole contract", () => {
    expect(() => contract.assertHost(createHost(engine, () => {}))).not.toThrow();
  });

  it("offers the four functions with their own lengths and parts", () => {
    expect(RECIPES.map(recipe => recipe.mode)).toEqual(Object.keys(MODES));
    expect(RECIPES.map(recipe => recipe.range.max)).toEqual([30, 30, 10, 30]);
    // From 4 to 30 s, as @simpligen/workflow-core 0.4.2 plans it.
    const parts = Array.from({ length: 27 }, (_, i) => RECIPES[0].passesFor(i + 4)).join("");
    expect(parts).toBe("111111222233333444445555566");
    expect(RECIPES[2].passesFor(10)).toBe(1);
    expect(sizeOf(RECIPES[0], RECIPES[0].defaultSize)).toBe("768p");
  });

  it("adds the face as second view for a person with one portrait, and only then", async () => {
    const crop = vi.fn(async (file: File) => new File(["face"], `face-of-${file.name}`));
    const one = await requestFor(input("people", ["a/luz.png"]), engine, crop);
    expect(one.pictures).toHaveLength(2);
    expect(one.pictures[1]).toMatch(/face-of-luz\.png$/);
    expect(one).toMatchObject({ mode: "people", size: "768p", clip: { path: "clip", start: 1, seconds: 5 }, removeBackground: true });
    expect((await requestFor(input("people", ["a", "b"]), engine, crop)).pictures).toEqual(["a", "b"]);
    expect((await requestFor(input("things", ["a"]), engine, crop)).pictures).toEqual(["a"]);
    expect(crop).toHaveBeenCalledTimes(1);
  });

  it("estimates only what was measured, once per part", () => {
    const things = RECIPES[1];
    expect(estimatedMinutes(things, "768p", 5)).toBe(2.7);
    expect(estimatedMinutes(things, "768p", 9)).toBeNull();
    expect(estimatedMinutes(things, "768p", 10)).toBe(5.4);
    expect(estimatedMinutes(things, "480p", 5)).toBeNull();
    expect(estimatedMinutes(RECIPES[0], "768p", 5)).toBeNull();
  });

  it("follows the parts of a long clip", async () => {
    const long = input("things", ["a"]); long.clip.seconds = 12;
    const id = await engine.start(await requestFor(long, engine));
    vi.advanceTimersByTime(1_200);
    expect(engine.getRun(id)).toMatchObject({ pass: 2, passes: 2, status: "running" });
  });

  it("simulates a run to its end, giving back the clip", async () => {
    const id = await engine.start(await requestFor(input("things", ["a"]), engine));
    expect(engine.getRun(id)?.status).toBe("queued");
    expect(engine.getRun(id)).toBe(engine.getRun(id));
    vi.advanceTimersByTime(800);
    expect(engine.getRun(id)).toMatchObject({ status: "running", pass: 1, chunkProgress: 40, cancellable: true });
    vi.advanceTimersByTime(2_000);
    expect(engine.getRun(id)).toMatchObject({ status: "done", resultPath: "clip" });
  });

  it("stops a cancelled run for good", async () => {
    const id = await engine.start(await requestFor(input("things", ["a"]), engine));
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
