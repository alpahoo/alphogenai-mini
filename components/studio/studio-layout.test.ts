import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (name: string) => readFileSync(path.join(__dirname, name), "utf8");

describe("« Image et vidéo » in the shared frame", () => {
  it("is the same page as the other tools: settings, result, creations", () => {
    const studio = source("studio.tsx");
    expect(studio).toMatch(/<ToolFrame title="Image et vidéo"/);
    for (const part of ["inputs={", "foot={<CreateFoot", "bar={", "strip={<HistoryRail"]) expect(studio).toContain(part);
  });

  it("has one button that starts a creation, under the settings, with the reasons it is unavailable", () => {
    const panel = source("create-panel.tsx");
    expect(panel).toContain("disabled={!s.canGenerate}");
    expect(panel).toContain("<GenerateBlockers blockers={s.blockerList} />");
    const callers = ["create-panel", "advanced-panel", "result-stage", "image-result", "history-rail", "montage-panel", "assistant-chat", "assistant-proposal", "reference-library", "preset-picker"].filter((f) => /\bs\.generate\(/.test(source(`${f}.tsx`)));
    expect(callers).toEqual(["create-panel"]);
  });
});
