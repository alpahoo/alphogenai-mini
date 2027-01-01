import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STUDIO_MODELS } from "./catalog";
import { french, frenchManifest } from "./french";
import type { StudioManifest } from "./manifest";

const messages = (file: string, pattern: RegExp) => [...readFileSync(file, "utf8").matchAll(pattern)].map((m) => m[1]);

describe("French wording of « Image et vidéo »", () => {
  it("translates every reason the access check can give", () => {
    const found = messages("lib/comfy/gate-blockers.ts", /message: "([^"]+)"/g);
    expect(found.length).toBeGreaterThan(5);
    for (const m of [...found, "The GPU authorization expired on 2026-11-09.", "The GPU authorization has no valid expiry date."]) expect(french(m), m).not.toBe(m);
  });
  it("translates the states, the failures, the form checks and the assistant's notes", () => {
    const found = [
      ...messages("lib/studio/stage.ts", /(?:description|label): "([^"]+)"/g).filter((m) => !/reconcile|Reserved|budget|invoice|Budget reserved for|Billing|Reconciled/i.test(m)),
      ...messages("lib/studio/status.ts", /^ {2}[A-Z_]+: "([^"]+)"/gm),
      ...messages("lib/studio/blockers.ts", /kind: "(?:wait|form)", message: "([^"]+)"/g),
      ...messages("lib/studio/agent/chat-session.ts", /^ {2}\w+: "([^"]+)",$/gm),
      ...messages("app/api/admin/studio/assistant/route.ts", /^ {2}\w+: "([^"]+)",$/gm),
      ...messages("lib/studio/manifest.ts", /errors\[p\.key\] = "([^"]+)"/g),
    ];
    expect(found.length).toBeGreaterThan(20);
    for (const m of found) expect(french(m), m).not.toBe(m);
  });
  it("shows an unknown message as it came", () => expect(french("Something new")).toBe("Something new"));
  it("changes only the words of a model: keys, values, bounds and workflows stay those of the server", () => {
    const bare = (m: StudioManifest) => ({ ...m, studio: { ...m.studio, reference: { ...m.studio?.reference, label: "" } }, params: m.params.map((p) => ({ ...p, label: "", help: "", optionLabels: Object.keys(p.optionLabels ?? {}).sort() })) });
    for (const { manifest } of STUDIO_MODELS) {
      expect(bare(frenchManifest(manifest!))).toEqual(bare(manifest!));
    }
  });
});
