import { describe, expect, it } from "vitest";
import { CHARACTER_LORA, runInput, template } from "@/modal_app/simplijutsu/render.mjs";
import { RECIPES } from "./recipes";

const recipe = { id: "simplijutsu-people", range: { min: 4, max: 30 }, slots: 2, sizes: [{ index: 4, label: "768p (native)" }] };
const shape = { seconds: 12, width: 1080, height: 1920, hasAudio: true };
const job = {
  mode: "people", clip: { file: "clip.mp4", start: 1, seconds: 10 }, pictures: ["picture_1.png"], sentence: "the man",
  size: "768p", removeBackground: true, greenScreen: true, seed: 7,
};

describe("the job of our page, given to SimpliJutsu's own code", () => {
  it("becomes the input their editor would send", () => {
    expect(runInput(job, recipe, shape)).toEqual({
      mode: "people", recipeId: "simplijutsu-people", sentence: "the man", switches: { greenScreen: true }, removeBackground: true, size: 4, quality: null, seed: 7,
      clip: { path: "input/simplijutsu/uploads/clip.mp4", start: 1, seconds: 10, width: 1080, height: 1920, hasAudio: true },
      pictures: [{ path: "input/simplijutsu/uploads/picture_1.png" }],
    });
  });

  it.each([
    ["SIZE_NOT_SUPPORTED", { size: "720p" }],
    ["SECONDS_OUT_OF_RANGE", { clip: { ...job.clip, seconds: 31 } }],
    ["CLIP_WINDOW_OUT_OF_RANGE", { clip: { ...job.clip, start: 3 } }],
    ["PICTURE_COUNT_OUT_OF_RANGE", { pictures: ["a.png", "b.png", "c.png"] }],
    ["INVALID_SEED", { seed: null }],
  ])("refuses with %s", (code, change) => {
    expect(() => runInput({ ...job, ...change }, recipe, shape)).toThrow(expect.objectContaining({ code }));
  });

  it("uses the approved character swap, in their people graph only", async () => {
    const theirs = async () => `"lora_name": "${CHARACTER_LORA.from}"`;
    expect(await template(theirs, "/simplijutsu/api/workflow/video_simplijutsu_people.json")).toBe(`"lora_name": "${CHARACTER_LORA.to}"`);
    expect(await template(theirs, "/simplijutsu/api/workflow/video_simplijutsu_things.json")).toContain(CHARACTER_LORA.from);
    await expect(template(async () => "{}", "/simplijutsu/api/workflow/video_simplijutsu_people.json")).rejects.toMatchObject({ code: "SIMPLIJUTSU_TEMPLATE_CHANGED" });
  });

  it("knows the same modes as the page", () => {
    expect(RECIPES.map(({ mode, range, slots }) => [mode, range.max, slots])).toEqual([["people", 30, 2], ["things", 30, 2], ["restyle", 10, 1], ["motion", 30, 1]]);
  });
});
