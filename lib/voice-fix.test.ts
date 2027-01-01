import { describe, expect, it } from "vitest";
import { JOINED, lineWindow, readChoice, readSpans, sampleOf, voiceSamples } from "./voice-fix";

const spans = [{ from: 0.3, to: 5.2 }, { from: 5.7, to: 12.9 }, { from: 13.3, to: 16.5 }, { from: 16.5, to: 23.6 }];
const lines = spans.map((s, i) => ({ ...s, role: i % 2 ? "guest" : "host", text: `l${i}` }));

describe("voice fixes", () => {
  it("accepts ordered times only", () => {
    expect(readSpans(spans, 4, 29)).toEqual(spans);
    expect(readSpans(spans, 3, 29)).toBeNull();
    expect(readSpans([spans[1], spans[0]], 2, 29)).toBeNull();
    expect(readSpans([{ from: 0, to: 99 }], 1, 29)).toBeNull();
    expect(readSpans([{ from: 0, to: NaN }], 1, 29)).toBeNull();
  });
  it("never looks over the neighbours", () => {
    expect(lineWindow(spans, 1, 29)).toEqual({ from: 5.45, to: 13.1 });
    expect(lineWindow(spans, 3, 29)).toEqual({ from: 16.5, to: 23.9 });
  });
  it("copies the same person's voice, another line first", () => {
    expect(voiceSamples(lines, 3)).toEqual([1, 3]);
    expect(voiceSamples(lines, 0)).toEqual([2, 0]);
    expect(voiceSamples([{ from: 0, to: 2, role: "host", text: "" }], 0)).toEqual([]);
  });
  it("joins the short lines of one person, without the faulty one when it can", () => {
    const short = [0, 3, 6, 9, 12].map((from, i) => ({ from, to: from + 1.6, role: i % 2 ? "theo" : "vincent", text: `l${i}` }));
    expect(voiceSamples(short, 0)).toEqual([JOINED]);
    expect(sampleOf(short, 0, JOINED, 20)).toMatchObject({ text: "l2 l4", parts: [{ from: 5.7, to: 7.9 }, { from: 11.7, to: 13.9 }] });
    expect(sampleOf(short, 1, JOINED, 20).text).toBe("l1 l3"); // too short without it
    expect(voiceSamples(short.slice(0, 2), 1)).toEqual([]);
  });
  it("refuses a choice that would erase the rest", () => {
    const takes = [{ from: 17.2, to: 23.5, doubts: [] }];
    const good = { take: 0, shift: 0.05, from: 17.2, to: 23.5, gain_db: -2 };
    expect(readChoice(good, takes, 29)).toEqual(good);
    for (const bad of [{ take: 1 }, { shift: 1 }, { gain_db: 40 }, { from: 2 }, { to: 28 }, { to: 17.3 }, { from: "17" }]) expect(readChoice({ ...good, ...bad }, takes, 29)).toBeNull();
  });
});
