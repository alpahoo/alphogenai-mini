import { describe, expect, it } from "vitest";
import { assignShots, buildBlockPrompt, costCents, pickVoiceSample, planBlocks, planSeconds, type DialogueLine, type SpeakerRole } from "./multishot";
import { mp3DurationSeconds } from "./mp3-duration";

const line = (role: SpeakerRole, seconds: number, text = "Bonjour"): DialogueLine =>
  ({ id: text, role, seconds, text, audioUrl: `https://cdn.test/${role}-${seconds}.mp3` });
const cast = { language: "fr", hostName: "Paul", guestName: "Julie", hostLook: "navy jacket" };

/** MPEG1 Layer III, 128 kbit/s, 44.1 kHz: 417 bytes and 1152 samples per frame. */
function mp3(frames: number, prefix: number[] = []): Uint8Array {
  const out = new Uint8Array(prefix.length + frames * 417);
  out.set(prefix);
  for (let i = 0; i < frames; i++) out.set([0xff, 0xfb, 0x90, 0x00], prefix.length + i * 417);
  return out;
}

describe("planBlocks", () => {
  it("never exceeds the block limit and keeps every line in order", () => {
    const lines = Array.from({ length: 14 }, (_, i) => line(i % 2 ? "guest" : "host", 2 + (i % 5), `L${i}`));
    const blocks = planBlocks(lines, 15);
    expect(blocks.every((b) => b.seconds <= 15 && Number.isInteger(b.seconds))).toBe(true);
    expect(blocks.flatMap((b) => b.lines.map((l) => l.text))).toEqual(lines.map((l) => l.text));
    expect(blocks.every((b) => Math.abs(b.lines[b.lines.length - 1].end - b.seconds) < 1e-6)).toBe(true);
  });
  it("never plans more than the model's 45 seconds", () => {
    expect(Math.max(...planBlocks(Array.from({ length: 20 }, () => line("host", 5)), 999).map((b) => b.seconds))).toBeLessThanOrEqual(45);
  });
  it("gives a very short dialogue a playable length", () => expect(planBlocks([line("host", 1)], 30)[0].seconds).toBe(4));
  it("refuses a line that cannot fit, missing audio, or an empty podcast", () => {
    expect(() => planBlocks([line("host", 31)], 30)).toThrow(/split it/);
    expect(() => planBlocks([line("host", Number.NaN)], 30)).toThrow(/audio/);
    expect(() => planBlocks([], 30)).toThrow();
  });
});

describe("assignShots", () => {
  it("cuts at every line, including when one person speaks twice", () => {
    for (const roles of [["host", "guest", "host", "guest"], ["host", "host", "host", "guest"], ["guest", "guest"]] as SpeakerRole[][]) {
      const shots = assignShots(roles.map((role) => ({ role })), new Set([0, 2]));
      expect(shots[0]).toBe("wide");
      shots.forEach((s, i) => {
        if (i) expect(s).not.toBe(shots[i - 1]);
        if (s !== "wide") expect(s).toBe(roles[i]);
      });
    }
  });
});

describe("buildBlockPrompt", () => {
  it("quotes the exact lines, the gaze rule and the right voice for each speaker", () => {
    const block = planBlocks([line("host", 3, 'Il a dit "oui"\nhier'), line("guest", 3, "Vraiment ?"), line("host", 3, "Oui")], 30)[0];
    const prompt = buildBlockPrompt(block, cast);
    expect(prompt).toContain("\"Il a dit 'oui' hier\"");
    expect(prompt).toMatch(/frontal close-up of Julie exactly as Image 3.*voice from Audio 2: "Vraiment \?"/);
    expect(prompt).toContain("straight into the lens");
    expect(prompt).toContain("Both speak French");
    expect(prompt).toContain("Paul is the person on the left (navy jacket)");
  });
});

describe("voices, price and duration", () => {
  it("prefers a sample near 8 seconds and refuses a voice with none usable", () => {
    expect(pickVoiceSample([line("host", 3), line("host", 9), line("host", 20)], "host").seconds).toBe(9);
    expect(() => pickVoiceSample([line("host", 1)], "host")).toThrow();
  });
  it("counts whole cents", () => {
    expect(costCents(60, 5)).toBe(300);
    expect(costCents(3, 2.5)).toBe(8);
    expect(planSeconds([{ seconds: 30 }, { seconds: 29 }])).toBe(59);
  });
  it("reads an MP3's real duration, with or without an ID3 tag", () => {
    const expected = (100 * 1152) / 44100;
    expect(mp3DurationSeconds(mp3(100))).toBeCloseTo(expected, 3);
    expect(mp3DurationSeconds(mp3(100, [0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 5, 0xff, 0xfb, 0x90, 0, 0]))).toBeCloseTo(expected, 3);
    expect(mp3DurationSeconds(new TextEncoder().encode("<html>not found</html>"))).toBeNull();
  });
});
