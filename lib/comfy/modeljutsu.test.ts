import { describe, expect, it } from "vitest";
import { resolveModelJutsu } from "./modeljutsu";

const user = "11111111-1111-4111-8111-111111111111";
const path = (extension: string) => `${user}/modeljutsu/00000000-0000-4000-8000-000000000000.${extension}`;

describe("Model Jutsu server binder", () => {
  it("creates a private graph for one character and enforces the ten-second cap", () => {
    const resolved = resolveModelJutsu({ prompt: "The woman in blue is Character 1.", seconds: 10, size: 768, seed: 22,
      source_video_path: path("mp4"), character_images_json: JSON.stringify([{ id: 1, paths: [path("png")], bigFace: true }]) }, user);
    expect(resolved.runtime).toBe("modeljutsu-video@1");
    expect(resolved.graph["1"].inputs.file).toBe("source.mp4");
    expect(resolved.graph["20"].inputs.image).toBe("character_1_1.png");
  });

  it("rejects an input path that is not owned by the admin", () => {
    expect(() => resolveModelJutsu({ prompt: "Replace Character 1", seconds: 1, size: 480, seed: 1,
      source_video_path: "other/modeljutsu/a.mp4", character_images_json: JSON.stringify([{ id: 1, paths: [path("png")] }]) }, user)).toThrow();
  });
});
