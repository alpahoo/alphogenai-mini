import { describe, expect, it } from "vitest";
import { buildModelJutsuPrompt, missingPromptSections, modelJutsuPromptToSend, normalizeModelJutsuInput } from "./config";

describe("Model Jutsu configuration", () => {
  it("hard limits the admin module to five seconds and one character", () => {
    const input = normalizeModelJutsuInput({
      sentence: "  Replace the woman  ", seconds: 20, size: 1080 as 480 | 768, promptMaker: true,
      redrawEveryShot: false, smallFaces: false, characters: Array.from({ length: 6 }, (_, id) => ({
        id, images: ["a.png", "b.png", "c.png"], bigFace: true, clothing: "video", accessories: "video",
      })),
    });
    expect(input.seconds).toBe(5);
    expect(input.size).toBe(768);
    expect(input.characters).toHaveLength(1);
    expect(input.characters.every(character => character.images.length === 2)).toBe(true);
  });

  it("keeps the original scene explicit in the prompt", () => {
    const prompt = buildModelJutsuPrompt({ sentence: "The woman in blue is Character 1.", seconds: 5, size: 768,
      promptMaker: true, redrawEveryShot: false, smallFaces: false,
      characters: [{ id: 1, images: ["luz.png"], bigFace: true, clothing: "video", accessories: "video" }] });
    expect(prompt).toContain("The woman in blue is Character 1.");
    expect(prompt).toContain("Preserve the original video composition");
  });

  it("sends the options with prompt maker, and the full prompt untouched without it", () => {
    const input = { sentence: "The woman is Character 1.", seconds: 5, size: 768 as const, promptMaker: true, redrawEveryShot: false, smallFaces: false,
      characters: [{ id: 1, images: ["luz.png"], bigFace: false, clothing: "reference" as const, accessories: "video" as const }] };
    expect(modelJutsuPromptToSend(input)).toContain("the clothes from the reference image");
    const full = "subject_definitions:\na\n\nsummary:\nb\n\nretention_analysis:\nc\n\ndetailed_description:\nd";
    expect(modelJutsuPromptToSend({ ...input, promptMaker: false, sentence: full })).toBe(full);
    expect(missingPromptSections(full)).toEqual([]);
    expect(missingPromptSections("The woman is Character 1.")).toHaveLength(4);
  });
});
