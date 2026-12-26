import { describe, expect, it } from "vitest";
import { resolveModelJutsu } from "./modeljutsu";

const user = "11111111-1111-4111-8111-111111111111";
const path = (extension: string) => `${user}/modeljutsu/00000000-0000-4000-8000-000000000000.${extension}`;

describe("Model Jutsu server binder", () => {
  it("creates a private graph for one character and accepts ten seconds", () => {
    const resolved = resolveModelJutsu({ prompt: "The woman in blue is Character 1.", seconds: 10, size: 768, seed: 22,
      source_video_path: path("mp4"), character_images_json: JSON.stringify([{ id: 1, paths: [path("png")], bigFace: true }]) }, user);
    expect(resolved.runtime).toBe("modeljutsu-video@1");
    expect(resolved.graph["1"].inputs.file).toBe("source.mp4");
    expect(resolved.graph["20"].inputs.image).toBe("character_1_1.png");
    expect(resolved.graph["5"].inputs.big_face_1).toBe(false);
    expect(resolved.params.redraw_every_shot).toBe("false");
    expect([resolved.params.single_take, resolved.graph["14"].inputs.single_take]).toEqual(["false", false]);
    expect(resolved.params.small_faces).toBe("false");
  });

  it("rejects more than ten seconds and multi-character settings", () => {
    const base = { prompt: "Replace Character 1", size: 480, seed: 1, source_video_path: path("mp4") };
    expect(() => resolveModelJutsu({ ...base, seconds: 11, character_images_json: JSON.stringify([{ id: 1, paths: [path("png")] }]) }, user)).toThrow("1 and 10");
    expect(() => resolveModelJutsu({ ...base, seconds: 5, character_images_json: JSON.stringify([{ id: 1, paths: [path("png")] }, { id: 2, paths: [path("png")] }]) }, user)).toThrow("exactly 1");
  });

  it("refuses a short prompt when prompt maker is off, before any GPU is reserved", () => {
    expect(() => resolveModelJutsu({ prompt: "The woman is Character 1.", prompt_maker: false, seconds: 5, size: 768, seed: 22,
      source_video_path: path("mp4"), character_images_json: JSON.stringify([{ id: 1, paths: [path("png")] }]) }, user)).toThrow("subject_definitions");
  });

  it("rejects an input path that is not owned by the admin", () => {
    expect(() => resolveModelJutsu({ prompt: "Replace Character 1", seconds: 1, size: 480, seed: 1,
      source_video_path: "other/modeljutsu/a.mp4", character_images_json: JSON.stringify([{ id: 1, paths: [path("png")] }]) }, user)).toThrow();
  });
});
