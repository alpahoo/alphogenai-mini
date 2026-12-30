import { describe, expect, it } from "vitest";
import { docToScript, scriptToDoc } from "./single-take-script-doc";

describe("script ↔ editor document", () => {
  it.each([
    "",
    "0-4s: VINCENT holds a @glass.",
    '0-4s: @VINCENT says: "Le @badge ?"\n\n4-7s: the @gate-12 door, @glass@x and me@mail.com',
    "line one\n\n\nline four with «@quote» and “@other”",
  ])("goes back to the same text: %j", (script) => expect(docToScript(scriptToDoc(script))).toBe(script));

  it("makes a chip of each call outside the spoken words only", () => {
    const doc = scriptToDoc('a @glass. "@badge"');
    expect(doc.content![0].content).toEqual([
      { type: "text", text: "a " },
      { type: "mention", attrs: { id: "glass", label: null } },
      { type: "text", text: '. "@badge"' },
    ]);
  });

  it("reads hard breaks as new lines", () => {
    expect(docToScript({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "a" }, { type: "hardBreak" }, { type: "text", text: "b" }] }] })).toBe("a\nb");
  });
});
