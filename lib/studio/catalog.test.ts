import { describe, expect, it } from "vitest";
import { isSwapRun, runTitle } from "./catalog";

describe("run titles", () => {
  it("names Model Jutsu runs and keeps the other models", () => {
    expect(runTitle("modeljutsu@1")).toBe("Model Jutsu · MiniMax H3");
    expect(runTitle("viggle-remake@1")).toBe("Viggle Remake · MiniMax H3");
    expect(runTitle("simplijutsu@1")).toBe("Studio Remplacer · SimpliJutsu");
    expect(isSwapRun("viggle-remake@1")).toBe(true);
    expect(runTitle("moss-image@1")).toBe("MOSS-Image");
    expect(runTitle(null)).toBe("MiniMax H3");
    expect(isSwapRun("minimax-h3@1")).toBe(false);
  });
});
