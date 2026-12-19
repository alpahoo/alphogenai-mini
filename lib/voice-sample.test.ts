import { describe, expect, it } from "vitest";
import { cutSample, encodeWav } from "./voice-sample";

describe("encodeWav", () => {
  it("writes a readable 16-bit mono file", () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 2]), 48_000);
    const view = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.slice(0, 4), ...wav.slice(8, 16), ...wav.slice(36, 40))).toBe("RIFFWAVEfmt data");
    expect([view.getUint32(4, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint32(28, true), view.getUint32(40, true)]).toEqual([44, 1, 48_000, 96_000, 8]);
    expect([44, 46, 48, 50].map((at) => view.getInt16(at, true))).toEqual([0, 32767, -32767, 32767]);
  });
});

describe("cutSample", () => {
  it("mixes the channels, skips the silence at the start and cuts the rest", () => {
    const left = new Float32Array(1000).fill(0.4, 500), right = new Float32Array(1000).fill(0.2, 500);
    const out = cutSample([left, right], 100, 2)!;
    expect(out).toHaveLength(200);
    expect(out[0]).toBe(0);
    expect(out[10]).toBeCloseTo(0.3);
  });
  it("refuses a silent or empty recording", () => {
    expect(cutSample([new Float32Array(100)], 100)).toBeNull();
    expect(cutSample([], 100)).toBeNull();
  });
});
