import { describe, expect, it } from "vitest";
import { TakeInputError, buildTakePrompt, parseTakeInputs, scriptEnd, spokenWords, takeUrls, takeWarnings } from "./single-take";

const valid = {
  mode: "image", image_url: " https://cdn.test/v.png ", scene: "VINCENT sits behind his desk.", offscreen: "THEO, a light voice.",
  script: '0-4s: Vincent: "Nom. Prénom."\n4-15s: Theo: «C\'est le tien.»', camera: "push_in", language: "fr", seconds: 15, resolution: "480p",
};
const make = (patch: Record<string, unknown> = {}) => parseTakeInputs({ ...valid, ...patch });
const refs = {
  mode: "references", aspect: "16:9", voices_agreed: true,
  images: [{ url: "https://cdn.test/face.png", note: 'VINCENT: "face" and suit.' }, { url: "https://cdn.test/room.png", note: "the office" }],
  videos: [{ url: "https://cdn.test/move.mp4", note: "the camera movement" }],
  voices: [{ url: "https://cdn.test/v.wav", name: "Vincent", seconds: 10 }, { url: "https://cdn.test/t.wav", name: "Theo", seconds: 8 }],
};
const voice = (patch: Record<string, unknown>) => ({ ...refs, voices: [{ ...refs.voices[0], ...patch }] });

describe("parseTakeInputs", () => {
  it("trims and keeps what was typed", () => expect(make()).toMatchObject({ image_url: "https://cdn.test/v.png", seconds: 15 }));
  it.each([
    [{ scene: " " }], [{ script: "" }], [{ image_url: 3 }], [{ seconds: 46 }], [{ seconds: "15" }], [{ resolution: "1080p" }],
    [{ camera: "constructor" }], [{ language: "xx" }], [{ script: "a".repeat(6001) }], [{ mode: "toString" }], [{ mode: undefined }], [{ mode: "extend" }],
    [{ ...refs, images: [], videos: [] }], [{ ...refs, images: "x" }], [{ ...refs, images: [null] }], [{ ...refs, aspect: "4:3" }],
    [{ ...refs, images: [{ url: "https://cdn.test/a.png", note: " " }] }], [{ ...refs, images: Array(11).fill(refs.images[0]) }],
    [{ ...refs, voices_agreed: false }], [{ ...refs, voices_agreed: "true" }], [voice({ seconds: 1 })], [voice({ seconds: "abc" })], [voice({ seconds: 46 })], [voice({ name: "" })],
    [{ ...refs, voices: [refs.voices[0], { ...refs.voices[1], name: "VINCENT" }] }],
  ])("refuses %j", (patch) => expect(() => make(patch)).toThrow(TakeInputError));
});

describe("what each mode keeps", () => {
  const all = { ...refs, image_url: "https://cdn.test/v.png", video_url: "https://cdn.test/take.mp4" };
  it("sends only the files of the chosen mode", () => {
    expect(takeUrls(make({ ...all, mode: "image" }))).toEqual(["https://cdn.test/v.png"]);
    expect(takeUrls(make({ ...all, mode: "extend" }))).toEqual(["https://cdn.test/take.mp4"]);
    expect(takeUrls(make(all))).toEqual(["face.png", "room.png", "move.mp4", "v.wav", "t.wav"].map((f) => `https://cdn.test/${f}`));
  });
  it("numbers the references and ties each voice to its character", () => {
    const prompt = buildTakePrompt(make(refs));
    expect(prompt).toContain("Image1: VINCENT: 'face' and suit. Image2: the office. Video1: the camera movement.");
    expect(prompt).toContain("Audio1 is the voice of Vincent: every line of Vincent is in the voice of Audio1");
    expect(prompt).toContain("Audio2 is the voice of Theo");
    expect(prompt).toContain("never swap the voices");
    expect(prompt).not.toContain("input image");
  });
  it("continues a video without speaking of a first image", () => {
    const prompt = buildTakePrompt(make({ mode: "extend", video_url: "https://cdn.test/take.mp4" }));
    expect(prompt).toContain("The next 15 seconds of one single continuous take.");
    expect(prompt).toContain("from the framing of the last frame of the input video");
    expect(prompt).not.toMatch(/input image|START FRAME/);
  });
  it("mentions no recording when there is none", () => expect(buildTakePrompt(make({ ...refs, voices: [] }))).not.toContain("Audio1"));
});

describe("buildTakePrompt", () => {
  it("asks for one take and carries the script as typed", () => {
    const prompt = buildTakePrompt(make());
    expect(prompt).toContain("One single continuous 15-second take. No cut");
    expect(prompt).toContain(valid.script);
    expect(prompt).toContain("VOICES, in French");
    expect(prompt).toContain("the face of the person off camera is never shown");
    expect(prompt).not.toContain("..");
  });
  it("does not mention an off-camera person when there is none", () => {
    expect(buildTakePrompt(make({ offscreen: "" }))).not.toMatch(/off camera/);
  });
  it("stays under the provider's 20,000 characters at the largest size", () => {
    expect(buildTakePrompt(make({ scene: "a".repeat(1200), offscreen: "a".repeat(400), script: "a".repeat(6000) })).length).toBeLessThan(20_000);
  });
});

describe("advice", () => {
  it("counts only the words in quotation marks", () => {
    expect(spokenWords('Vincent: "Le badge, tu l\'as eu où ?" Theo: «Maman.» “Oui”')).toBe(8);
  });
  it("reads the last second of the script", () => {
    expect(scriptEnd(valid.script)).toBe(15);
    expect(scriptEnd("Vincent: rien")).toBeNull();
  });
  it("has nothing to say about a well-paced take with one voice", () => expect(takeWarnings(make({ offscreen: "" }))).toEqual([]));
  it("points out silence, speed, overflow and look-alike voices", () => {
    expect(takeWarnings(make({ script: "0-5s: silence" }))[0]).toMatch(/nobody will speak/);
    expect(takeWarnings(make({ seconds: 5, script: `0-5s: "${"mot ".repeat(20)}"` }))[0]).toMatch(/too fast/);
    expect(takeWarnings(make({ seconds: 10 })).join()).toMatch(/runs to 15 s/);
    expect(takeWarnings(make()).join()).toMatch(/almost alike/);
    expect(takeWarnings(make(refs)).join()).not.toMatch(/almost alike|never names/);
    expect(takeWarnings(make(voice({ name: "Julie" }))).join()).toMatch(/never names Julie/);
    expect(takeWarnings(make({ mode: "extend", video_url: "https://cdn.test/a.mp4" })).join()).toMatch(/Time the script from 0/);
  });
});
