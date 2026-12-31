import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RECIPES } from "@/components/simplijutsu/recipes";
import { LIMITS, estimateRender, failureText, timeLimit } from "@/lib/simplijutsu/config";
import { deadlineSeconds, resolveSimplijutsu } from "./simplijutsu";

const owner = "11111111-1111-4111-8111-111111111111";
const file = (n: number, ext: string, who = owner) => `${who}/simplijutsu/2222222${n}-2222-4222-8222-222222222222.${ext}`;
const good = {
  mode: "people", clip: { path: file(1, "mp4"), start: 1.23456, seconds: 9.60001 }, pictures: [file(2, "png"), file(3, "jpg")],
  sentence: " the woman ", size: "768p", parts: 1, removeBackground: true, greenScreen: false,
};

describe("a SimpliJutsu render request", () => {
  it("becomes the fields the engine reads", () => {
    const { params, hash, deadline } = resolveSimplijutsu(good, owner);
    const { seed, ...fields } = params;
    expect(fields).toEqual({
      prompt: "the woman", sentence: "the woman", mode: "people", start: 1.235, seconds: 9.6, size: "768p", remove_background: true, green_screen: false,
      clip_path: good.clip.path, pictures_json: JSON.stringify(good.pictures),
    });
    expect(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 31).toBe(true);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(deadline).toBe(timeLimit("768p", 9.6) + 620);
    const engine = readFileSync("modal_app/simplijutsu_app.py", "utf8");
    for (const [, name] of engine.slice(engine.indexOf("def job_from"), engine.indexOf("async def until_stopped")).matchAll(/params\["(\w+)"\]/g)) expect(params).toHaveProperty(name);
  });

  it.each([
    [{ mode: "video" }], [{ mode: "constructor" }], [{ clip: { ...good.clip, seconds: 31 } }], [{ clip: { ...good.clip, seconds: 3.9 } }], [{ clip: { ...good.clip, start: -1 } }],
    [{ clip: { ...good.clip, start: "1" } }], [{ mode: "restyle", size: "512p", pictures: [file(2, "png")], clip: { ...good.clip, seconds: 11 } }], [{ size: "720p" }],
    [{ sentence: "  " }], [{ sentence: "x".repeat(3001) }], [{ pictures: [] }], [{ mode: "motion" }], [{ removeBackground: "yes" }],
    [{ clip: { ...good.clip, path: file(1, "mp4", owner.replace("1", "2")) } }], [{ clip: { ...good.clip, path: file(1, "png") } }], [{ pictures: [file(2, "mp4")] }],
    [{ pictures: [`${owner}/simplijutsu/../x.png`] }],
  ])("is refused before any reservation: %j", change => {
    expect(() => resolveSimplijutsu({ ...good, ...change }, owner)).toThrow();
  });

  it("is refused for a function switched off", () => {
    const style = { ...good, mode: "restyle", size: "704p", pictures: [file(2, "png")], clip: { ...good.clip, seconds: 5 } };
    expect(() => resolveSimplijutsu(style, owner)).toThrow("Cette fonction est désactivée");
    expect(() => resolveSimplijutsu({ ...style, mode: "motion", size: "768p" }, owner)).not.toThrow();
  });

  it("follows the page's and the engine's own limits", () => {
    for (const recipe of RECIPES) {
      const limits = LIMITS[recipe.mode as keyof typeof LIMITS];
      expect([limits.longest, limits.pictures, limits.sizes]).toEqual([recipe.range.max, recipe.slots, recipe.sizes.map(size => size.label.split(" ")[0])]);
    }
    const jobs = readFileSync("modal_app/simplijutsu/jobs.py", "utf8");
    expect(jobs).toContain('H3_SIZES = ("480p", "544p", "608p", "672p", "768p", "928p", "1088p")');
    expect(jobs).toContain('{"people": (30, 2, H3_SIZES), "things": (30, 2, H3_SIZES), "restyle": (10, 1, ("512p", "704p")), "motion": (30, 1, H3_SIZES)}');
    expect(jobs).toContain('130 if job["size"] in ("928p", "1088p") else 60');
    expect(timeLimit("1088p", 30)).toBe(4200);
    expect(deadlineSeconds("1088p", 30)).toBeLessThan(5400); // The database's own ceiling.
  });
});

describe("the price shown before a render", () => {
  it("is a measure only where one was made", () => {
    expect(estimateRender("things", "768p", 5)).toMatchObject({ seconds: 160, measured: true });
    expect(estimateRender("things", "768p", 5)?.usd).toBeCloseTo(0.42, 2);
    for (const [mode, size, seconds] of [["people", "608p", 5], ["people", "480p", 10], ["motion", "480p", 5], ["things", "768p", 10], ["things", "480p", 5], ["restyle", "512p", 5], ["motion", "768p", 10]] as const) expect(estimateRender(mode, size, seconds)?.measured).toBe(false);
    expect(estimateRender("people", "480p", 5)).toMatchObject({ seconds: 100, measured: true });
    expect(estimateRender("people", "480p", 5)?.usd).toBeCloseTo(0.26, 2);
    expect(estimateRender("people", "768p", 5)).toMatchObject({ seconds: 184, measured: true });
    expect(estimateRender("motion", "768p", 5)).toMatchObject({ seconds: 257, measured: true });
    expect(estimateRender("motion", "768p", 5)?.usd).toBeCloseTo(0.67, 2);
    expect(estimateRender("people", "768p", 10)).toMatchObject({ seconds: 417, measured: true });
    expect(estimateRender("people", "768p", 10)?.usd).toBeCloseTo(1.08, 2);
    expect(estimateRender("restyle", "704p", 5)).toMatchObject({ seconds: 101, measured: true });
    expect(estimateRender("things", "", 5)).toBeNull();
  });
  it("exists for every mode and size, grows with the clip, and stays under the limit", () => {
    for (const [mode, { longest, sizes }] of Object.entries(LIMITS)) for (const size of sizes) {
      const short = estimateRender(mode as "people", size, 4)!, long = estimateRender(mode as "people", size, longest)!;
      expect(long.usd).toBeGreaterThan(short.usd);
      expect(long.usd).toBeLessThan(long.maxUsd);
    }
  });
  it("never shows a raw code as an explanation", () => expect(failureText("SOMETHING_NEW")).toBe("Le rendu a échoué."));
});
