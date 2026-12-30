import { describe, expect, it } from "vitest";
import {
  BIBLE_STEPS, REF_KINDS, STORAGE_KEY, bibleProgress, bibleWarnings, calledEntries, linkMention, newEntry, readStoredBibles, sentImages, tagName, unquoted,
  type Bible, type BibleEntry, type RefKind,
} from "./single-take-library";
import { buildTakePrompt, parseTakeInputs } from "./single-take";

const entry = (kind: RefKind, name: string, shots: [string, string, string?][]): BibleEntry =>
  ({ id: `${kind}-${name}`, kind, name, shots: shots.map(([label, url, note = ""], n) => ({ id: `${name}-${n}`, label, url, note })) });

const bible: Bible = {
  project: "Porte 12",
  entries: [
    entry("character", "VINCENT", [["Front", "https://cdn.test/v-front.png", "his face"], ["Profile", ""], ["Hands", "https://cdn.test/v-hands.png", "same skin as the face"]]),
    entry("prop", "glass", [["Alone", "https://cdn.test/glass.png", "half full of water"]]),
    entry("prop", "badge", [["Camera side", "https://cdn.test/badge.png", "THEO's photo on the left"]]),
    entry("set", "office", [["Wide", "https://cdn.test/office.png", "desk, screens, cold light"]]),
    entry("prop", "radio", [["Alone", ""]]),
  ],
};

const SCRIPT = `0-4s: VINCENT sits in the @office, a @glass in his hand. He looks up and says: "Nom. Prénom."
4-7s: THEO, off camera: "Morel. Théo." The radio on the desk crackles.
7-12s: VINCENT turns the @badge in his fingers and says: "Le @badge, tu l'as eu où ?"`;

describe("calledEntries and sentImages", () => {
  it("sends only what the script calls, in the order of the first call", () => {
    expect(calledEntries(bible, SCRIPT).map((c) => c.entry.name)).toEqual(["VINCENT", "office", "glass", "badge"]);
    const sent = sentImages(bible, SCRIPT);
    expect(sent.map((s) => s.url)).toEqual([
      "https://cdn.test/v-front.png", "https://cdn.test/v-hands.png", "https://cdn.test/office.png", "https://cdn.test/glass.png", "https://cdn.test/badge.png",
    ]);
    expect(sent[1]).toMatchObject({ name: "VINCENT", note: "VINCENT, hands: same skin as the face", label: "Hands" });
  });

  it("does not count a call inside the spoken words, a lower-case character name or a shot left out", () => {
    expect(calledEntries(bible, 'VINCENT says: "@glass"').map((c) => c.entry.name)).toEqual(["VINCENT"]);
    expect(calledEntries(bible, "vincent looks down.")).toEqual([]);
    const skipped = { ...bible, entries: bible.entries.map((e) => (e.name === "glass" ? { ...e, shots: [{ ...e.shots[0], skip: true }] } : e)) };
    expect(sentImages(skipped, "a @glass").length).toBe(0);
  });

  it("matches names whatever the case and accents of the call", () => {
    const b: Bible = { project: "", entries: [entry("character", "THÉO", [["Front", "https://cdn.test/t.png"]])] };
    expect(sentImages(b, "@theo listens.").map((s) => s.name)).toEqual(["THÉO"]);
  });
});

describe("the prompt", () => {
  const take = (script: string) => parseTakeInputs({
    mode: "references", aspect: "16:9", scene: "VINCENT behind the desk of the @office.", offscreen: "THEO, holding the @badge", script,
    camera: "still", language: "fr", seconds: 15, resolution: "480p", images: sentImages(bible, `${script} @office @badge`),
  });

  it("writes the image numbers where the script calls a reference, and nowhere in the spoken words", () => {
    const prompt = buildTakePrompt(take(SCRIPT));
    expect(prompt).toContain("Image1: VINCENT, front: his face.");
    expect(prompt).toContain("a glass (Image4) in his hand");
    expect(prompt).toContain("sits in the office (Image3)");
    expect(prompt).toContain("turns the badge (Image5) in his fingers");
    expect(prompt).toContain('"Le @badge, tu l\'as eu où ?"');
    expect(prompt).toContain("SCENE: VINCENT (Image1, Image2) behind the desk of the office (Image3).");
    expect(prompt).toContain("holding the badge (Image5)");
  });

  it("gives every image of a character", () => {
    expect(buildTakePrompt(take("0-15s: @VINCENT waits."))).toContain("VINCENT (Image1, Image2) waits.");
  });

  it("drops the @ of a name that has no image", () => {
    expect(buildTakePrompt(take("0-15s: the @radio crackles."))).toContain("the radio crackles.");
  });

  it("keeps the names through the server's checks", () => {
    expect(take(SCRIPT).images.map((i) => i.name)).toEqual(["VINCENT", "VINCENT", "office", "glass", "badge"]);
    expect(parseTakeInputs({ ...take(SCRIPT), images: [{ url: "https://cdn.test/a.png", note: "x", name: "a b<c>" }] }).images[0].name).toBe("abc");
  });
});

describe("bibleWarnings", () => {
  it("warns about what the script names without a reference, with the moment", () => {
    const w = bibleWarnings(bible, SCRIPT, ["VINCENT", "THEO"]);
    expect(w.map((x) => x.id)).toEqual(["character-theo", "missing-radio"]);
    expect(w[0]).toMatchObject({ moment: "4-7s", kind: "character", fix: { action: "add", name: "THEO" } });
    expect(w[1].text).toContain('"radio" (4-7s) has no reference');
    expect(w[1].fix).toMatchObject({ action: "add", kind: "prop", name: "radio" });
  });

  it("leaves the furniture to the set, the spoken words alone, and plurals to their word", () => {
    expect(bibleWarnings(bible, 'VINCENT says: "Pose ton phone."').map((w) => w.id)).toEqual([]);
    expect(bibleWarnings({ project: "", entries: [] }, "0-4s: Two cups on the desk.").map((w) => w.id)).toEqual(["missing-cup", "set-desk"]);
  });

  it("asks to call a reference the script names without its @", () => {
    const w = bibleWarnings(bible, "0-15s: VINCENT drinks from the glass.");
    expect(w).toEqual([expect.objectContaining({ id: "link-glass", level: "link", fix: expect.objectContaining({ action: "link", name: "glass" }) })]);
  });

  it("names a call that matches nothing", () => {
    expect(bibleWarnings(bible, "0-15s: VINCENT picks up the @phone.")[0]).toMatchObject({ id: "unknown-phone", level: "unknown", kind: "prop" });
  });

  it("counts a thing shown in another reference's notes", () => {
    expect(bibleWarnings(bible, "0-15s: VINCENT looks at the screens.").map((w) => w.id)).toEqual([]);
  });

  it("does not take stage directions for props", () => {
    expect(bibleWarnings(bible, "0-15s: THEO, off camera, waits. VINCENT looks into the camera.", ["THEO"]).map((w) => w.id)).toEqual(["character-theo"]);
  });

  it("ignores capitals that are not names", () => {
    expect(bibleWarnings(bible, "0-15s: VINCENT waits.\n\nWHO SPEAKS: nobody. FRAMING: ONLY VINCENT.").map((w) => w.id)).toEqual([]);
  });
});

describe("linkMention", () => {
  it("writes the @ at the first mention outside the spoken words", () => {
    expect(linkMention('VINCENT: "the glass" and the glass, then the glass.', "glass")).toBe('VINCENT: "the glass" and the @glass, then the glass.');
    expect(linkMention("two glasses", "glass")).toBe("two @glass");
    expect(linkMention("a @glass", "glass")).toBe("a @glass");
    expect(linkMention("THÉO regarde le café.", "Théo")).toBe("@Théo regarde le café.");
    expect(linkMention('Il dit : "Théo" puis THÉO se retourne.', "Théo")).toBe('Il dit : "Théo" puis @Théo se retourne.');
  });
});

describe("building and storing", () => {
  it("suggests the shots of each kind", () => {
    expect(BIBLE_STEPS.map((s) => s.kind)).toEqual([...REF_KINDS, "voices"]);
    const e = newEntry("character", " old Theo ");
    expect(e).toMatchObject({ kind: "character", name: "old-Theo" });
    expect(e.shots.map((s) => s.label)).toEqual(["Front", "3/4", "Profile", "Full body", "Hands"]);
    expect(tagName("gate 12 / walkway!")).toBe("gate-12--walkway");
  });

  it("counts the shots filled", () => expect(bibleProgress(bible)).toEqual({ filled: 5, total: 7 }));

  it("blanks the spoken words without moving anything", () => {
    expect(unquoted('a "b c" d')).toBe("a       d");
  });

  it("reads back what was stored, and drops what is malformed", () => {
    const stored = JSON.stringify({ current: "Porte 12", projects: { "Porte 12": bible } });
    expect(readStoredBibles(stored).projects["Porte 12"]).toEqual(bible);
    expect(readStoredBibles(stored).current).toBe("Porte 12");
    expect(readStoredBibles(null)).toEqual({ current: "", projects: {} });
    expect(readStoredBibles("{oops")).toEqual({ current: "", projects: {} });
    const bad = readStoredBibles(JSON.stringify({ current: "x", projects: { a: { entries: [{ kind: "weapon" }, null, { kind: "prop", name: "<b>", shots: [null, { url: 3 }] }] } } }));
    expect(bad.current).toBe("a");
    expect(bad.projects.a.entries).toEqual([expect.objectContaining({ kind: "prop", name: "b", shots: [expect.objectContaining({ label: "Image", url: "" })] })]);
    expect(STORAGE_KEY).toMatch(/v1$/);
  });
});
