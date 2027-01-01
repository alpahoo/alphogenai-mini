import { describe, expect, it } from "vitest";
import { assignShots, buildBlockPrompt, cleanLineText, costCents, estimateSeconds, layoutBlock, pickVoiceSample, planBlocks, planSeconds, type DialogueLine, type SpeakerRole } from "./multishot";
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
    expect(() => planBlocks([line("host", 31)], 30)).toThrow(/coupez-la/);
    expect(() => planBlocks([line("host", Number.NaN)], 30)).toThrow(/son utilisable/);
    expect(() => planBlocks([], 30)).toThrow();
  });
});

describe("editing a line", () => {
  it("keeps the pace of the recorded voice and ignores punctuation", () => {
    const original = { text: "Bonjour à tous", seconds: 2.4 };
    expect(estimateSeconds(original, original.text)).toBe(2.4);
    expect(estimateSeconds(original, "Bonjour à tous, et bienvenue à toutes et à tous")).toBeCloseTo(2.4 * 37 / 12, 1);
    expect(estimateSeconds(original, "Bonjour à tous !!!")).toBe(2.4);
    expect(estimateSeconds(original, "Oui")).toBe(0.8);
  });
  it("lays out a rewritten block and refuses one past the model limit", () => {
    const lines = [{ ...line("host", 5), shot: "wide" as const }, { ...line("guest", 6), shot: "guest" as const }];
    const block = layoutBlock(2, lines);
    expect(block).toMatchObject({ index: 2, seconds: 12 });
    expect(block.lines[1].end).toBeCloseTo(12, 6);
    expect(() => layoutBlock(0, [{ ...line("host", 46), shot: "wide" }])).toThrow(/bloc 1 durerait 47 s.*Raccourcissez/);
  });
  it("cleans typed text and refuses empty or huge lines", () => {
    expect(cleanLineText("  deux\n lignes ", "Line 1")).toBe("deux lignes");
    expect(() => cleanLineText("   ", "Line 2")).toThrow(/Line 2 : le texte est vide/);
    expect(() => cleanLineText("x".repeat(601), "Line 3")).toThrow(/trop long/);
    expect(() => cleanLineText(42, "Line 4")).toThrow(/vide/);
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
    expect(prompt).toMatch(/frontal close-up of Julie \(on the right\) exactly as Image 3.*voice of Audio 2, answering Paul.*"Vraiment \?"/);
    expect(prompt).toContain("they look at each other while talking and listening");
    expect(prompt).toContain("never in profile");
    expect(prompt).toMatch(/Julie \(on the right\) exactly as Image 3.*glancing now and then toward Paul, off-screen to the left of the frame/);
    expect(prompt).toContain("Both speak French");
    expect(prompt).toContain("Paul is the person on the left (navy jacket)");
  });
  it("ties each voice to its face from the first word, and has the hosts look at each other", () => {
    const block = planBlocks([line("host", 3, "Bonjour"), line("guest", 3, "Salut")], 30)[0];
    const prompt = buildBlockPrompt(block, cast);
    expect(prompt).toMatch(/wide shot exactly as Image 1.*Paul \(on the left, navy jacket\) turns the head toward Julie and talks to Julie with the voice of Audio 1, .*"Bonjour" Only Paul's lips move\. Julie turns the head toward Paul, looks at Paul and listens/);
    expect(prompt).toContain("never swap them: every line of Paul is in the voice of Audio 1, every line of Julie in the voice of Audio 2, from the very first word");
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
