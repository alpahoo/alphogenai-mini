import { describe, expect, it } from "vitest";
import { heardMoments } from "@/components/tool-frame/heard";
import { missingInput, spokenLines, toPay, type Block, type Form } from "./shared";

const form: Form = { podcast_id: "p", wide_url: "https://a.test/w.png", host_url: "https://a.test/h.png", guest_url: "https://a.test/g.png", host_name: "", guest_name: "", host_look: "", guest_look: "", block_seconds: 30, provider: "metaso" };
const block = (index: number, patch: Partial<Block> = {}): Block => ({
  index, seconds: 10, cents: 50, status: "planned", updated_at: "", video_url: null, error: null,
  lines: [{ role: "host", shot: "wide", text: "Bonjour", from: 0, to: 4 }, { role: "guest", shot: "guest", text: "Salut", from: 4, to: 10 }], ...patch,
});

it("says what is missing, one thing at a time", () => {
  expect(missingInput(form)).toBeNull();
  expect(missingInput({ ...form, podcast_id: "" })).toMatch(/podcast/);
  expect(missingInput({ ...form, guest_url: " " })).toMatch(/droite/);
});
it("pays changed blocks first, like the server", () => {
  expect(toPay([block(0, { status: "ready" }), block(1), block(2, { status: "ready", text_changed: true })]).map((b) => b.index)).toEqual([2, 1]);
});
it("puts several blocks end to end, each voice under its name", () => {
  expect(spokenLines([block(0), block(1)], { host_name: "Paul" }).map((l) => [l.title, l.tone, l.from, l.to]))
    .toEqual([["Paul", "on", 0, 4], ["Invité", "off", 4, 10], ["Paul", "on", 10, 14], ["Invité", "off", 14, 20]]);
});
describe("heardMoments", () => {
  it("fills the real silences, and skips the tiny ones", () => {
    const spoken = spokenLines([block(0)], {});
    expect(heardMoments(spoken, [{ from: 1, to: 3 }, { from: 3.2, to: 5 }], 10).map((m) => [m.title, m.from, m.to]))
      .toEqual([["Silence", 0, 1], ["Animateur", 1, 3], ["Invité", 3.2, 5], ["Silence", 5, 10]]);
  });
});
