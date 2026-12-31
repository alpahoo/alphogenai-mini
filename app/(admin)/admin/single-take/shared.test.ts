import { describe, expect, it } from "vitest";
import { parseTakeInputs, type TakeInputs } from "@/lib/single-take";
import { missingInput, quoteIsMaximum, type Quote } from "./shared";

const base: TakeInputs = {
  provider: "muapi", mode: "image", image_url: "https://a.test/i.png", images: [], videos: [], voices: [], voices_agreed: false, video_url: "", video_seconds: 0, aspect: "16:9",
  scene: "S", offscreen: "", script: '0-5s: A says: "x"', camera: "still", language: "fr", seconds: 5, resolution: "480p",
};
const refs: TakeInputs = { ...base, mode: "references", image_url: "", images: [{ url: "https://a.test/i.png", note: "face" }], voices: [{ url: "https://a.test/v.wav", name: "A", seconds: 5 }], voices_agreed: true };

describe("missingInput", () => {
  it("lets a complete form through, as the server does", () => {
    for (const form of [base, refs]) { expect(missingInput(form)).toBeNull(); expect(() => parseTakeInputs({ ...form })).not.toThrow(); }
  });
  it.each<[TakeInputs, RegExp]>([
    [{ ...base, image_url: " " }, /image de départ/], [{ ...base, mode: "extend" }, /vidéo à continuer/], [{ ...base, scene: "" }, /qui et où/], [{ ...base, script: "" }, /script/],
    [{ ...refs, images: [] }, /au moins une/], [{ ...refs, images: [{ url: "https://a.test/i.png", note: "" }] }, /prendre/],
    [{ ...refs, voices: [{ ...refs.voices[0], name: "" }] }, /nom de personnage/], [{ ...refs, voices_agreed: false }, /accord/],
  ])("says what is missing (%#), which the server refuses too", (form, text) => {
    expect(missingInput(form)).toMatch(text);
    expect(() => parseTakeInputs({ ...form })).toThrow();
  });
});

it("announces a maximum only when MuAPI is sent a video", () => {
  const q = (inputs: Partial<TakeInputs>) => quoteIsMaximum({ inputs: { ...refs, ...inputs } } as Quote);
  const videos = [{ url: "https://a.test/v.mp4", note: "n", seconds: 5 }];
  expect([q({}), q({ videos }), q({ videos, provider: "metaso" })]).toEqual([false, true, false]);
});
