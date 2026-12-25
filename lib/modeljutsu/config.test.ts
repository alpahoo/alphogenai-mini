import { describe, expect, it } from "vitest";
import { buildModelJutsuPrompt, normalizeModelJutsuInput } from "./config";

describe("Model Jutsu configuration", () => {
  it("hard limits the admin module to ten seconds and four characters", () => {
    const input = normalizeModelJutsuInput({
      sentence: "  Replace the woman  ", seconds: 20, size: 1080 as 480 | 768, promptMaker: true,
      redrawEveryShot: false, smallFaces: false, characters: Array.from({ length: 6 }, (_, id) => ({
        id, images: ["a.png", "b.png", "c.png"], bigFace: true, clothing: "video", accessories: "video",
      })),
    });
    expect(input.seconds).toBe(10);
    expect(input.size).toBe(768);
    expect(input.characters).toHaveLength(4);
    expect(input.characters.every(character => character.images.length === 2)).toBe(true);
  });

  it("keeps the original scene explicit in the prompt", () => {
    const prompt = buildModelJutsuPrompt({ sentence: "The woman in blue is Character 1.", seconds: 10, size: 768,
      promptMaker: true, redrawEveryShot: false, smallFaces: false,
      characters: [{ id: 1, images: ["luz.png"], bigFace: true, clothing: "video", accessories: "video" }] });
    expect(prompt).toContain("The woman in blue is Character 1.");
    expect(prompt).toContain("Preserve the original video composition");
  });
});
