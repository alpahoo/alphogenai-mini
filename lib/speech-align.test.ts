import { describe, expect, it } from "vitest";
import { alignLines, voiceScore } from "./speech-align";

const RATE = 16_000;
/** Fake voices (a buzz of 400 Hz harmonics) at the given times, over a faint hum. */
function recording(seconds: number, voices: [number, number][]) {
  const out = new Float32Array(seconds * RATE);
  for (let i = 0; i < out.length; i++) {
    const t = i / RATE;
    out[i] = 0.002 * Math.sin(i * 12.9898) + 0.01 * Math.sin(2 * Math.PI * 60 * t);
    if (voices.some(([a, b]) => t >= a && t < b)) out[i] += 0.2 * Math.sin(2 * Math.PI * 400 * t) + 0.1 * Math.sin(2 * Math.PI * 1200 * t);
  }
  return out;
}
const heard = (seconds: number, voices: [number, number][], lines: { text: string; from: number; to: number }[]) =>
  alignLines(voiceScore(recording(seconds, voices), RATE), lines);

const LINES = [
  { text: "La passerelle. Deux minutes, pas plus.", from: 3, to: 7 },
  { text: "Et toi ?", from: 7, to: 9 },
  { text: "Moi, je lui ai déjà dit au revoir.", from: 9, to: 13 },
];

describe("alignLines", () => {
  it("finds lines said earlier than the script asked", () => {
    const voices: [number, number][] = [[1.6, 3.7], [5.5, 5.9], [8.8, 10.4]];
    const found = heard(15, voices, LINES)!;
    found.forEach((line, i) => {
      expect(Math.abs(line.from - voices[i][0])).toBeLessThan(0.2);
      expect(Math.abs(line.to - voices[i][1])).toBeLessThan(0.2);
    });
  });
  it("keeps a line whole when the actor pauses at a comma", () => {
    const found = heard(12, [[1, 1.6], [2.2, 3.2], [4.5, 5.2]], [{ text: "Le badge, tu l'as eu où ?", from: 0, to: 4 }, { text: "C'est le tien.", from: 0, to: 4 }])!;
    expect([found[0].from, found[0].to, found[1].from].map((v) => Math.round(v * 2) / 2)).toEqual([1, 3, 4.5]);
  });
  it("keeps the order, and never overlaps", () => {
    const found = heard(15, [[2, 3], [3.3, 3.8], [4, 6]], LINES)!;
    for (let i = 1; i < found.length; i++) expect(found[i].from).toBeGreaterThanOrEqual(found[i - 1].to);
  });
  it("gives no answer rather than a wrong one when nobody speaks", () => {
    expect(heard(10, [], LINES)).toBeNull();
    expect(alignLines(voiceScore(new Float32Array(RATE * 5), RATE), LINES)).toBeNull();
    expect(alignLines(new Float32Array(0), LINES)).toBeNull();
    expect(heard(10, [[1, 2]], [])).toBeNull();
  });
  it("answers quickly for a long podcast", () => {
    const voices = Array.from({ length: 60 }, (_, i): [number, number] => [i * 3 + 0.5, i * 3 + 2.3]);
    // 180 s in steps of 50 ms, with a voice in the middle of every 3 s.
    const score = Float32Array.from({ length: 3600 }, (_, f) => (f % 60 >= 10 && f % 60 < 46 ? 1 : -1));
    const started = performance.now();
    expect(alignLines(score, voices.map(([from, to]) => ({ text: "Une phrase de taille moyenne ici.", from, to })))).toHaveLength(60);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
