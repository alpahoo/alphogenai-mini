import { describe, expect, it } from "vitest";
import { MAX_PAINT_PROMPT, SCENE_LIMITS, buildPaintPrompt, buildVideoPrompt, parseScene, sceneProblems, timecode, validFrames, videoPromptProblems, type Scene, type SceneText } from "./config";
import { parseSceneReply, sceneInstructions, sheetFrames } from "./scene-llm";

export const scene: Scene = {
  replaced: "the woman with straight light-brown hair and an olive green t-shirt.", character: "a woman in her late twenties with freckles and long curly dark brown hair",
  outfit: "a loose white t-shirt and blue jeans", remove: "straight hair, olive green t-shirt", setting: "a paved terrace with a red brick wall", action: "At 00:00.000 <Subject 1> faces the camera", sound: "light wind",
  keyframes: [{ frame: 74, pose: "in profile toward frame right" }, { frame: 216, pose: "facing the camera, lips closed" }],
};

describe("Remake texts", () => {
  it("writes the six sections with the time of each painted frame", () => {
    const prompt = buildVideoPrompt(scene, { frames: 243 });
    expect(videoPromptProblems(prompt, 2)).toEqual([]);
    expect(prompt).toContain("<Picture 1> from [Shot 1] at 00:03.083, <Picture 2> from [Shot 1] at 00:09.000");
    expect(prompt).toContain("to 00:10.125 with no cut");
    expect(prompt).not.toMatch(/\.\.|undefined| ,/);
  });
  it("works with a single painted frame", () => {
    for (const remove of ["red hair, blue hat", "red hair, no blue hat."]) expect(buildVideoPrompt({ ...scene, remove }, { frames: 124 })).toContain(": no red hair, no blue hat, no printed text");
    const prompt = buildVideoPrompt({ ...scene, remove: "", sound: "", keyframes: [scene.keyframes[1]] }, { frames: 124 });
    expect(videoPromptProblems(prompt, 1)).toEqual([]);
    expect(prompt).toContain("<Picture 1> is a frame of the target video");
  });
  it("refuses an edited prompt that would fail or ignore a picture", () => {
    const prompt = buildVideoPrompt(scene, { frames: 243 });
    expect(videoPromptProblems(prompt, 1).join()).toContain("n'existe pas");
    expect(videoPromptProblems(prompt, 3).join()).toContain("<Picture 3>");
    expect(videoPromptProblems("A woman walks", 1).join()).toContain("Sections manquantes");
  });
  it("names the photos in the picture instruction and stays within the provider's limit", () => {
    expect(buildPaintPrompt(scene, scene.keyframes[0], 2)).toContain("<Picture 2> and <Picture 3>");
    expect(buildPaintPrompt(scene, scene.keyframes[0], 1)).not.toContain("<Picture 3>");
    const longest = Object.fromEntries((Object.keys(SCENE_LIMITS) as SceneText[]).map(k => [k, "x".repeat(SCENE_LIMITS[k])])) as Record<SceneText, string>;
    try { expect(buildPaintPrompt({ ...longest, keyframes: [] }, { frame: 1, pose: "y".repeat(250) }, 2).length).toBeLessThanOrEqual(MAX_PAINT_PROMPT); }
    catch (error) { expect(String(error)).toContain("raccourcis"); }
  });
  it("cleans what the page or the model sends", () => {
    const parsed = parseScene({ replaced: " a \n b ", keyframes: [{ frame: 216, pose: "x" }, { frame: 74 }, { frame: 74 }, { frame: 243 }, { frame: 1.5 }, null] }, 243);
    expect(parsed.replaced).toBe("a b");
    expect(parsed.keyframes).toEqual([{ frame: 74, pose: "" }, { frame: 216, pose: "x" }]);
    expect(sceneProblems(parsed)).toContain("la pose de chaque image clé");
    expect(sceneProblems(scene)).toEqual([]);
    expect(parseScene("nope", 243).keyframes).toEqual([]);
  });
  it("reads the model's answer even inside a code block, and refuses an unreadable one", () => {
    expect(parseSceneReply("```json\n" + JSON.stringify(scene) + "\n```", 243).keyframes).toHaveLength(2);
    expect(() => parseSceneReply("Sorry", 243)).toThrow("illisible");
    expect(() => parseSceneReply("{}", 243)).toThrow("vide");
  });
  it("asks for a side view when the head turns, and for the jewellery to remove", () => {
    const text = sceneInstructions(243);
    expect(text).toContain("exactly 2 keyframes");
    expect(text).toContain("earrings");
    expect(text).toMatch(/"frame": N.*"frame": M/);
  });
  it("drops the traps seen in real answers: hair alone, and the outfit of the wrong person", () => {
    const read = (over: Partial<Scene>) => parseSceneReply(JSON.stringify({ ...scene, ...over }), 243);
    expect(read({ outfit: "a white t-shirt", remove: "hair, no olive green t-shirt., earrings" })).toMatchObject({ outfit: "a white t-shirt", remove: "olive green t-shirt, earrings" });
    const copied = read({ outfit: "an olive green crew neck t-shirt", remove: "straight brown hair, olive green t-shirt" });
    expect(copied.outfit).toBe("");
    expect(sceneProblems(copied)).toContain("sa tenue");
  });
  it("counts time like the engine", () => {
    expect([timecode(0), timecode(74), timecode(243)]).toEqual(["00:00.000", "00:03.083", "00:10.125"]);
    expect([90, 124, 243].every(validFrames) && ![89, 240, 260].some(validFrames)).toBe(true);
    expect(sheetFrames(243)).toEqual([0, 22, 44, 66, 88, 110, 132, 154, 176, 198, 220, 242]);
  });
});
