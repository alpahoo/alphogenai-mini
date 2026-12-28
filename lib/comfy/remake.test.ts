import { describe, expect, it } from "vitest";
import { buildVideoPrompt } from "@/lib/remake/config";
import { resolveRemake } from "./remake";
import { TEMPLATES, slugForTemplateVersion } from "./templates";

const owner = "11111111-1111-4111-8111-111111111111", at = (name: string) => `${owner}/remake/p1/${name}`;
const prompt = buildVideoPrompt({ replaced: "the man", character: "a woman", outfit: "a coat", remove: "", setting: "a park", action: "walks", sound: "", keyframes: [{ frame: 74, pose: "profile" }, { frame: 216, pose: "face" }] }, { frames: 243 });
const run = { prompt, frames: 243, seed: 0, clipPath: at("clip.mp4"), painted: [{ path: at("a.png"), frame: 74 }, { path: at("b.png"), frame: 216 }] };

describe("Remake run", () => {
  it("records what the GPU worker reads", () => {
    const { params, runtime, template } = resolveRemake(run, owner);
    expect([runtime, template]).toEqual(["viggle-remake@1", "viggle-remake@1"]);
    expect(params).toMatchObject({ frames: 243, seconds: 10, seed: 0, clip_path: at("clip.mp4") });
    expect(JSON.parse(String(params.painted_json))).toEqual(run.painted);
  });
  it("refuses what would fail on the GPU or belongs to someone else", () => {
    for (const change of [{ frames: 240 }, { seed: -1 }, { painted: [] }, { painted: [run.painted[1], run.painted[0]] }, { painted: [run.painted[0]] }, { clipPath: "other/remake/p1/clip.mp4" }, { clipPath: at("../../x.mp4") }, { prompt: "short" }])
      expect(() => resolveRemake({ ...run, ...change }, owner), JSON.stringify(change).slice(0, 80)).toThrow();
  });
  it("is known to the Studio but cannot start from its general form", () => {
    expect(slugForTemplateVersion("viggle-remake@1")).toBe("viggle-remake");
    expect(() => TEMPLATES["viggle-remake"].resolve({}, owner)).toThrow("Viggle Remake page");
  });
});
