import { describe, expect, it } from "vitest";
import { isModelJutsuRun, runTitle } from "./catalog";

describe("run titles", () => {
  it("names Model Jutsu runs and keeps the other models", () => {
    expect(runTitle("modeljutsu@1")).toBe("Model Jutsu · MiniMax H3");
    expect(runTitle("moss-image@1")).toBe("MOSS-Image");
    expect(runTitle(null)).toBe("MiniMax H3");
    expect(isModelJutsuRun("minimax-h3@1")).toBe(false);
  });
});
