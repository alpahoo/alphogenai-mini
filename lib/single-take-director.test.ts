import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { characters, directorMessages, directorNotes, offCamera, onCamera, parseDirectorReply, scriptLines, scriptMoments, whoSpeaksBlock, type DirectorInputs } from "./single-take-director";

const fixture = (name: string) => readFileSync(join(__dirname, "__fixtures__", name), "utf8").trim();
/** The script of take 7df36c8f: Vincent mouthed Théo's "Maman". */
const V1 = fixture("porte12-script-v1.txt");
/** The script of take 9192b1ed, judged perfect on 2026-12-21. */
const V2 = fixture("porte12-script-v2.txt");

const voice = (name: string) => ({ url: `https://cdn.test/${name}.wav`, name, seconds: 15 });
const take = (patch: Partial<DirectorInputs> = {}): DirectorInputs => ({
  mode: "references", seconds: 45, language: "fr",
  scene: "VINCENT, a serious airport security chief in his early fifties, sits behind a desk.\n\nTHÉO, a young man in his early twenties, remains mostly off camera.",
  offscreen: "THÉO, Vincent’s young adult son, remains off camera or only partially visible as a blurred dark silhouette in the foreground.",
  voices: [voice("VINCENT"), voice("THÉO")],
  images: [{ url: "https://cdn.test/1.png", note: "his face" }, { url: "https://cdn.test/2.png", note: "head lowered" }, { url: "https://cdn.test/3.png", note: "his look" }],
  videos: [], script: V2, ...patch,
});
const ids = (t: DirectorInputs) => directorNotes(t).map((n) => n.id.replace(/-\d+$/, ""));

describe("who is who", () => {
  it("finds the characters, the one off camera and the one on screen", () => {
    const t = take();
    expect(characters(t)).toEqual(["VINCENT", "THÉO"]);
    expect(offCamera(t)).toBe("THÉO");
    expect(onCamera(t)).toBe("VINCENT");
    expect(offCamera(take({ offscreen: "" }))).toBeNull();
  });
});

describe("scriptLines", () => {
  it("gives each of the 18 lines of the perfect take its speaker", () => {
    const lines = scriptLines(V2, ["VINCENT", "THÉO"]);
    expect(lines).toHaveLength(18);
    expect(lines.every((l) => l.speaker && !l.unclear)).toBe(true);
    expect(lines.filter((l) => l.speaker === "THÉO").map((l) => l.text)).toEqual(
      ["Morel, Théo.", "C'est le tien.", "Je voulais la voir avant qu'elle parte.", "Maman.", "Tu savais qu'elle partait ?", "Et ton rapport ?"]);
    expect(lines.find((l) => l.text === "Maman.")!.moment).toBe("27-30s");
  });
  it("sees that a name after \"looks at\" is not the speaker", () => {
    const line = scriptLines(V1, ["VINCENT", "THÉO"]).find((l) => l.text.startsWith("Ça ferme"))!;
    expect(line).toMatchObject({ speaker: "THÉO", unclear: true });
  });
});

describe("directorNotes", () => {
  it("has nothing to fix in the script of the perfect take", () => {
    expect(directorNotes(take()).filter((n) => n.level === "fix")).toEqual([]);
  });

  it("finds what went wrong in the take where Vincent mouthed Maman", () => {
    const notes = directorNotes(take({ script: V1, voices: [voice("VINCENT"), voice("THéO")] }));
    const text = notes.map((n) => n.text).join("\n");
    expect(text).toContain("La voix 2 s'appelle THéO, mais le script écrit");
    expect(text).toMatch(/27-30s : « [^»]*lips part slightly/);
    expect(notes.some((n) => n.id === "lips-closed")).toBe(true);
    expect(text).toMatch(/« Ça ferme dans six minutes\. » \(38-42s\) : le dernier nom avant cette réplique est TH/);
    expect(notes.some((n) => n.id === "who-speaks")).toBe(true);
    expect(notes.some((n) => n.id === "framing")).toBe(true);
  });

  it("renames a voice to the spelling of the script in one click", () => {
    const note = directorNotes(take({ voices: [voice("VINCENT"), voice("THéO")] })).find((n) => n.id === "voice-name-1")!;
    expect(note.fix!.patch.voices!.map((v) => v.name)).toEqual(["VINCENT", "THÉO"]);
  });

  it("adds the closed lips after each line of the person off camera", () => {
    const script = '0-3s: VINCENT says: "Nom, prénom." Then THÉO answers: "Morel, Théo."\n\n3-6s: VINCENT asks: "Le badge ?" THÉO answers: "C\'est le tien."';
    const fix = directorNotes(take({ script })).find((n) => n.id === "lips-closed")!.fix!;
    expect(fix.patch.script).toBe(script
      .replace('"Morel, Théo."', '"Morel, Théo." While THÉO speaks, VINCENT\'s lips stay closed and still.')
      .replace('"C\'est le tien."', '"C\'est le tien." While THÉO speaks, VINCENT\'s lips stay closed and still.'));
    expect(directorNotes(take({ script: fix.patch.script! })).some((n) => n.id === "lips-closed")).toBe(false);
  });

  it("writes WHO SPEAKS from the script, without repeating a spoken word", () => {
    const block = whoSpeaksBlock(take({ script: V2.split("\n\nWHO SPEAKS")[0] }))!;
    expect(block).toContain("THÉO, off camera, speaks exactly 6 times: at 0-3s, at 3-7s, at 23-27s, at 27-30s, at 30-33s and at 42-45s.");
    expect(block).toContain("VINCENT speaks exactly 12 times");
    expect(block).toContain("3 times at 38-42s");
    expect(block).not.toMatch(/Maman|Porte/);
    expect(whoSpeaksBlock(take({ script: V1 }))).toBeNull(); // a speaker is unclear: nothing is guessed
  });

  it("asks for a named speaker, a single quotation and the acting", () => {
    const notes = directorNotes(take({ script: '0-5s: "Bonjour." VINCENT says: "Bonjour."' }));
    expect(notes.map((n) => n.id)).toEqual(expect.arrayContaining(["twice-bonjour.", "acting", "end"]));
    expect(notes.find((n) => n.id.startsWith("speaker-"))!.text).toContain("aucun personnage n'est nommé juste avant cette réplique");
  });

  it("advises on images and reference videos", () => {
    const t = take({ script: V2.replaceAll("Image3", "the image"), videos: [{ url: "https://cdn.test/v.mp4", note: "x", seconds: 5 }], images: Array(4).fill(take().images[0]) });
    expect(ids(t)).toEqual(expect.arrayContaining(["images", "image", "videos"]));
    expect(directorNotes(t).find((n) => n.id === "image-2")!.text).toContain("Image3 n'est jamais appelée");
  });

  it("says nothing about an empty script", () => expect(directorNotes(take({ script: " " }))).toEqual([]));
});

describe("the director (language model)", () => {
  it("sends only text, with the method and the automatic checks", () => {
    const [system, user] = directorMessages({ take: take({ script: V1 }), wishes: "il encaisse en silence", answers: [] });
    expect(system.content).toContain("Name the speaker in CAPITALS");
    expect(system.content).toContain("Return ONLY a JSON object");
    const facts = JSON.parse(user.content);
    expect(facts.voices).toEqual(["Audio1: VINCENT", "Audio2: THÉO"]);
    expect(facts.automatic_checks.join()).toContain("lips part slightly");
    expect(user.content).not.toContain("https://");
  });

  it("reads the answer and shows the spoken lines that changed", () => {
    const raw = "```json\n" + JSON.stringify({
      questions: [{ question: "Qui dit « Maman » ?", options: ["Théo", "Vincent", ""] }],
      script: V2.replace('"Il attendra."', '"Il attendra bien."'),
      changes: [{ what: "Lèvres fermées pendant Maman", why: "Vincent l'articulait" }],
    }) + "\n```";
    const reply = parseDirectorReply(raw, take({ script: V1 }));
    expect(reply.questions).toEqual([{ question: "Qui dit « Maman » ?", options: ["Théo", "Vincent"] }]);
    expect(reply.dialogue).toEqual({ removed: ["Il attendra."], added: ["Il attendra bien."] });
    expect(reply.notes.filter((n) => n.level === "fix")).toEqual([]);
  });

  it("recounts WHO SPEAKS from the proposed script, and keeps FRAMING", () => {
    const wrong = V2.replace(/WHO SPEAKS:[\s\S]*?(?=\n\s*FRAMING:)/, "WHO SPEAKS:\nVINCENT speaks 9 times.\n");
    const reply = parseDirectorReply(JSON.stringify({ script: wrong }), take());
    expect(reply.script).not.toContain("9 times");
    expect(reply.script).toContain("VINCENT speaks exactly 12 times");
    expect(reply.script).toMatch(/exactly 12 times[^\n]*\n\nFRAMING:/);
    expect(parseDirectorReply(JSON.stringify({ script: V1 }), take()).script).toBe(V1); // nothing to recount
  });

  it.each([["not json"], ['{"questions":[]}'], ['{"script":"  "}']])("refuses an unusable answer: %s", (raw) => {
    expect(() => parseDirectorReply(raw, take())).toThrow(/Redemandez/);
  });
});

describe("scriptMoments", () => {
  it("gives the timeline every timed moment, silences included, and where it is written", () => {
    const script = '0-4s: VINCENT says: "Nom."\n4-7s: Silence.\n\nWHO SPEAKS: one voice.';
    const moments = scriptMoments(script, ["VINCENT"]);
    expect(moments.map((m) => [m.from, m.to, m.lines.map((l) => l.text)])).toEqual([[0, 4, ["Nom."]], [4, 7, []]]);
    expect(script.slice(moments[1].start, moments[1].end).trim()).toBe("4-7s: Silence.");
  });
});
