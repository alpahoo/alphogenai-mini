/**
 * Single take: one continuous shot, with its dialogue. Three ways to start, which
 * the model does not let us mix:
 *  - "image": an exact first frame, but the model invents the voices;
 *  - "references": images, videos and recorded voices to follow, but no exact first frame;
 *  - "extend": the rest of an existing video, to go past 45 seconds.
 *
 * The wording comes from the take that worked on 2026-12-19 (45 s, no cut, the
 * person opposite never shown): say it is one take, describe the start image,
 * lock the camera on one side, then give a timed script with the exact lines.
 */
export const TAKE_SECONDS = [5, 10, 15, 20, 30, 45] as const;
export const TAKE_RESOLUTIONS = ["480p", "720p"] as const;
export type TakeResolution = (typeof TAKE_RESOLUTIONS)[number];

export const CAMERAS = {
  push_in: {
    label: "Slow push-in",
    prompt: "one very slow, smooth cinematic push-in on a dolly toward the main character, with a barely perceptible handheld breathing, from the framing of the input image to a chest-up shot",
  },
  drift: {
    label: "Light handheld",
    prompt: "an almost still camera held by hand, with a barely perceptible breathing movement; the framing stays that of the input image",
  },
  pull_out: {
    label: "Slow pull-out",
    prompt: "one very slow, smooth cinematic pull-out on a dolly away from the main character, starting from the framing of the input image",
  },
  still: { label: "Fixed", prompt: "a locked camera on a tripod; the framing stays exactly that of the input image" },
} as const;
export type CameraKey = keyof typeof CAMERAS;

export const LANGUAGES = { fr: "French", en: "English", es: "Spanish", de: "German", it: "Italian", pt: "Portuguese" } as const;
export type LanguageKey = keyof typeof LANGUAGES;

export const TAKE_MODES = ["image", "references", "extend"] as const;
export type TakeMode = (typeof TAKE_MODES)[number];
export const TAKE_ASPECTS = ["16:9", "9:16"] as const;

export const TAKE_PROVIDERS = { muapi: "MuAPI", metaso: "Metaso" } as const;
export type TakeProvider = keyof typeof TAKE_PROVIDERS;

/**
 * `note` tells the model what to take from the file: "VINCENT's face and suit".
 * `name`: the entry of the reference bible it comes from ("glass"), called "@glass" in the script.
 */
export interface TakeReference { url: string; note: string; name?: string }
/** `seconds` is measured by the page: the providers bill the seconds of the videos they are sent. */
export interface TakeVideo extends TakeReference { seconds: number }
/** `name` is the character who has this voice, as written in the script. */
export interface TakeVoice { url: string; name: string; seconds: number }

export const MAX_IMAGES = 10;
export const MAX_VIDEOS = 5;
export const MAX_VOICES = 5;
export const VOICE_MIN_SECONDS = 2;
/** All the voice samples of one take together (limit published by two sellers of the model). */
export const VOICES_MAX_TOTAL_SECONDS = 45;
/** Metaso: reference videos together. Half a second of margin for the "45-second" clips that last 45.06 s. */
const METASO_VIDEOS_MAX_SECONDS = 45.5;
/** Detailed instructions for what the model should take from a reference file. */
export const MAX_NOTE = 600;
const MAX_NAME = 40;

/** What the form sends, once checked. Stored with the take so it can be used again. What the mode does not use is empty. */
export interface TakeInputs {
  /** Missing on takes made before 2026-12-20: they all went to MuAPI. */
  provider: TakeProvider;
  mode: TakeMode;
  image_url: string;
  images: TakeReference[];
  videos: TakeVideo[];
  voices: TakeVoice[];
  voices_agreed: boolean;
  video_url: string;
  video_seconds: number;
  aspect: (typeof TAKE_ASPECTS)[number];
  scene: string;
  offscreen: string;
  script: string;
  camera: CameraKey;
  language: LanguageKey;
  seconds: number;
  resolution: TakeResolution;
}

export const MAX_SCENE = 2500;
export const MAX_OFFSCREEN = 800;
export const MAX_SCRIPT = 9000;
const MAX_URL = 1000;

export class TakeInputError extends Error {}

function text(value: unknown, label: string, max: number, required: boolean): string {
  const clean = typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";
  if (required && !clean) throw new TakeInputError(`${label} is required.`);
  if (clean.length > max) throw new TakeInputError(`${label}: ${max} characters at most.`);
  return clean;
}

function choice<T extends string | number>(value: unknown, allowed: readonly T[], label: string): T {
  if (!allowed.includes(value as T)) throw new TakeInputError(`${label}: choose one of ${allowed.join(", ")}.`);
  return value as T;
}

function list(value: unknown, label: string, max: number): Record<string, unknown>[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TakeInputError(`${label}: a list is required.`);
  if (value.length > max) throw new TakeInputError(`${label}: ${max} at most.`);
  return value.map((item) => (item && typeof item === "object" ? item as Record<string, unknown> : {}));
}

/** One line, and no quotation marks: they would read as spoken words. */
const oneLine = (value: string) => value.replace(/["“”«»]/g, "'").replace(/\s+/g, " ").replace(/[.\s]+$/, "");

/** Same rule as the bible's tags: "@name" ends where the name ends. */
const refName = (value: unknown) => (typeof value === "string" ? value.trim().replace(/[^\p{L}\p{N}_-]/gu, "").slice(0, 30) : "");

const references = (value: unknown, label: string, max: number): TakeReference[] =>
  list(value, label, max).map((item, i) => {
    const name = refName(item.name);
    return {
      url: text(item.url, `${label} ${i + 1}`, MAX_URL, true),
      note: oneLine(text(item.note, `${label} ${i + 1}, what to take from it`, MAX_NOTE, true)),
      ...(name ? { name } : {}),
    };
  });

const foldName = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** Spoken words are left alone: an "@" inside quotation marks is said, not a reference. */
const MENTION_OR_QUOTE = /("[^"]*"|«[^»]*»|“[^”]*”)|(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu;
const QUOTED_TEXT = /("[^"]*"|«[^»]*»|“[^”]*”)/gu;

const insideQuotedText = (at: number, ranges: { start: number; end: number }[]) =>
  ranges.some(({ start, end }) => at >= start && at < end);

/**
 * "@glass" becomes "glass (Image3)", the number of the image sent with that name; a character with
 * several images gives "VINCENT (Image1, Image2)". A name with no image sent loses its "@" only.
 */
export function resolveMentions(text: string, images: TakeReference[]): string {
  const numbers = new Map<string, number[]>();
  images.forEach((im, n) => {
    if (im.name) numbers.set(foldName(im.name), [...(numbers.get(foldName(im.name)) ?? []), n + 1]);
  });
  const quoted = [...text.matchAll(QUOTED_TEXT)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
  const replacements: { start: number; end: number; value: string }[] = [];
  const imageLabel = (name: string) => {
    const sent = numbers.get(foldName(name));
    return sent ? `${name} (${sent.map((n) => `Image${n}`).join(", ")})` : name;
  };

  for (const match of text.matchAll(MENTION_OR_QUOTE)) {
    if (!match[2]) continue;
    const start = match.index;
    replacements.push({ start, end: start + match[0].length, value: imageLabel(match[2]) });
  }

  // The bible also accepts a character's name in capitals without an @, for example VINCENT.
  // Keep this generic: the current project names are not special cases.
  for (const name of new Set(images.map((im) => im.name).filter(Boolean))) {
    if (!name) continue;
    const expression = new RegExp(`(?<![\\p{L}\\p{N}_@-])${name.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&").toUpperCase()}(?![\\p{L}\\p{N}_-])`, "gu");
    for (const match of text.matchAll(expression)) {
      const start = match.index;
      if (insideQuotedText(start, quoted)) continue;
      replacements.push({ start, end: start + match[0].length, value: imageLabel(match[0]) });
    }
  }

  replacements.sort((a, b) => a.start - b.start || b.end - a.end);
  let out = "";
  let at = 0;
  for (const replacement of replacements) {
    if (replacement.start < at) continue;
    out += text.slice(at, replacement.start) + replacement.value;
    at = replacement.end;
  }
  return out + text.slice(at);
}

/** Without it the price would be wrong, so nothing can be sent. */
function videoSeconds(value: unknown, label: string): number {
  const seconds = Number(value);
  if (!(seconds > 0) || !Number.isFinite(seconds)) throw new TakeInputError(`${label}: its length cannot be read, so its price cannot either. Use an MP4 (H.264) file.`);
  return seconds;
}

function parseVideos(value: unknown): TakeVideo[] {
  const raw = list(value, "Reference video", MAX_VIDEOS);
  return references(value, "Reference video", MAX_VIDEOS).map((r, i) => ({ ...r, seconds: videoSeconds(raw[i].seconds, `Reference video ${i + 1}`) }));
}

function parseVoices(value: unknown): TakeVoice[] {
  const voices = list(value, "Voice", MAX_VOICES).map((item, i) => {
    const seconds = Number(item.seconds);
    if (!(seconds >= VOICE_MIN_SECONDS)) throw new TakeInputError(`Voice ${i + 1}: the recording must last ${VOICE_MIN_SECONDS} seconds or more.`);
    return { url: text(item.url, `Voice ${i + 1}`, MAX_URL, true), name: oneLine(text(item.name, `Voice ${i + 1}, whose voice it is`, MAX_NAME, true)), seconds };
  });
  if (sumSeconds(voices) > VOICES_MAX_TOTAL_SECONDS) {
    throw new TakeInputError(`The voice recordings must not last more than ${VOICES_MAX_TOTAL_SECONDS} seconds together.`);
  }
  if (new Set(voices.map((v) => v.name.toLowerCase())).size !== voices.length) throw new TakeInputError("Two voices have the same name.");
  return voices;
}

const sumSeconds = (items: { seconds: number }[]) => items.reduce((sum, x) => sum + x.seconds, 0);

/** Seconds of video sent to the provider, billed on top of the new ones. */
export const sentVideoSeconds = (i: TakeInputs): number => (i.mode === "extend" ? i.video_seconds : sumSeconds(i.videos));

/** Every file the provider will fetch. The server checks that each address is public. */
export const takeUrls = (i: TakeInputs): string[] =>
  [i.image_url, i.video_url, ...[...i.images, ...i.videos, ...i.voices].map((r) => r.url)].filter(Boolean);

/** Addresses are only trimmed here: the server checks them with `takeUrls`. */
export function parseTakeInputs(body: Record<string, unknown>): TakeInputs {
  const mode = choice(body.mode, TAKE_MODES, "Start from");
  const refs = mode === "references";
  const provider = choice(body.provider ?? "muapi", Object.keys(TAKE_PROVIDERS) as TakeProvider[], "Provider");
  if (provider === "metaso" && mode === "extend") throw new TakeInputError("Metaso cannot continue a video: choose MuAPI.");
  const images = refs ? references(body.images, "Reference image", MAX_IMAGES) : [];
  const videos = refs ? parseVideos(body.videos) : [];
  const voices = refs ? parseVoices(body.voices) : [];
  if (refs && images.length + videos.length === 0) throw new TakeInputError("Add at least one reference image or video.");
  if (provider === "metaso" && sumSeconds(videos) > METASO_VIDEOS_MAX_SECONDS) {
    throw new TakeInputError("Metaso accepts 45 seconds of reference videos together at most.");
  }
  if (voices.length > 0 && body.voices_agreed !== true) {
    throw new TakeInputError("Confirm that each voice is yours, or that its owner agreed.");
  }
  return {
    provider, mode, images, videos, voices,
    voices_agreed: voices.length > 0,
    image_url: mode === "image" ? text(body.image_url, "Start image", MAX_URL, true) : "",
    video_url: mode === "extend" ? text(body.video_url, "Video to continue", MAX_URL, true) : "",
    video_seconds: mode === "extend" ? videoSeconds(body.video_seconds, "Video to continue") : 0,
    aspect: refs ? choice(body.aspect, TAKE_ASPECTS, "Format") : "16:9",
    scene: text(body.scene, "Scene", MAX_SCENE, true),
    offscreen: text(body.offscreen, "Person off camera", MAX_OFFSCREEN, false),
    script: text(body.script, "Script", MAX_SCRIPT, true),
    camera: choice(body.camera, Object.keys(CAMERAS) as CameraKey[], "Camera"),
    language: choice(body.language, Object.keys(LANGUAGES) as LanguageKey[], "Language"),
    seconds: choice(body.seconds, TAKE_SECONDS, "Length"),
    resolution: choice(body.resolution, TAKE_RESOLUTIONS, "Resolution"),
  };
}

/** What the camera prompts call "the input image" in the two other modes. */
const FRAMING: Record<TakeMode, string> = {
  image: "the input image", references: "the opening frame", extend: "the last frame of the input video",
};

/** Metaso's documentation names references in Chinese: give both names where each one is introduced. */
const METASO_NAMES = { Image: "图", Video: "视频", Audio: "音频" } as const;
const named = (i: TakeInputs, kind: keyof typeof METASO_NAMES, n: number) =>
  `${kind}${n + 1}${i.provider === "metaso" ? ` (${METASO_NAMES[kind]}${n + 1})` : ""}`;

function opening(i: TakeInputs): string {
  const scene = resolveMentions(i.scene, i.images);
  if (i.mode === "image") return `START FRAME: exactly the input image. ${scene}`;
  if (i.mode === "extend") {
    return `CONTINUATION: the action goes on from the exact last frame of the input video, in the same shot, without a cut, a jump or a pause. The same people keep the same faces and the same voices. ${scene}`;
  }
  const refs = [
    ...i.images.map((r, n) => `${named(i, "Image", n)}: ${r.note}.`),
    ...i.videos.map((r, n) => `${named(i, "Video", n)}: ${r.note}.`),
  ];
  return `REFERENCES: ${refs.join(" ")}\n\nSCENE: ${scene}`;
}

export function buildTakePrompt(i: TakeInputs): string {
  const source = i.mode === "references" ? "the reference images" : i.mode === "extend" ? "the input video" : "the input image";
  const samples = i.voices.length
    ? ` ${i.voices.map((v, n) => `${named(i, "Audio", n)} is the voice of ${v.name}: every line of ${v.name} is in the voice of Audio${n + 1}, from the very first word.`).join(" ")} Take only the voice from these recordings, never their words${i.voices.length > 1 ? ", and never swap the voices" : ""}.`
    : "";
  const voices = i.offscreen
    ? ` The person off camera is only heard: ${resolveMentions(i.offscreen, i.images).replace(/[.\s]+$/, "")}. This voice is clearly different from the main character's. While it speaks, the main character's mouth stays closed and they listen.`
    : "";
  const side = i.offscreen
    ? " It always stays on the main character's side, never turns around, and the face of the person off camera is never shown."
    : " It never turns around.";
  return [
    `${i.mode === "extend" ? `The next ${i.seconds} seconds of one single continuous take.` : `One single continuous ${i.seconds}-second take.`} No cut, no dissolve, no shot change, no angle change. Naturalistic cinema, restrained acting.`,
    opening(i),
    `CAMERA: ${CAMERAS[i.camera].prompt.replace("the input image", FRAMING[i.mode])}.${side} Faces, hair, clothes, set and light stay exactly as in ${source}.`,
    `VOICES, in ${LANGUAGES[i.language]}: only the words in quotation marks are spoken, word for word, nothing added, nothing repeated. Each character keeps the same voice, with tight lip sync. Real silences between the lines.${samples}${voices}`,
    resolveMentions(i.script, i.images),
    "AUDIO: only the voices, close and natural, and a very quiet, steady room tone from the first frame to the last. No music. No subtitles, no on-screen text.",
  ].join("\n\n");
}

const QUOTED = /"([^"]+)"|«([^»]+)»|“([^”]+)”/g;

export function spokenWords(script: string): number {
  let words = 0;
  for (const m of script.matchAll(QUOTED)) words += (m[1] ?? m[2] ?? m[3]).match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
  return words;
}

/** Last second named by "10-16s:" at the start of a line, or null. */
export function scriptEnd(script: string): number | null {
  const ends = [...script.matchAll(/^\s*\d+(?:\.\d+)?\s*[-–—]\s*(\d+(?:\.\d+)?)\s*s?\s*:/gm)].map((m) => Number(m[1]));
  return ends.length ? Math.max(...ends) : null;
}

/** Above this pace the model drops words or speaks too fast. The take that worked had 1.7. */
const MAX_WORDS_PER_SECOND = 2.5;

export function takeWarnings(i: TakeInputs): string[] {
  const out: string[] = [];
  const words = spokenWords(i.script);
  const end = scriptEnd(i.script);
  if (words === 0) out.push("No line in quotation marks: nobody will speak, or the model will invent words.");
  else if (words / i.seconds > MAX_WORDS_PER_SECOND) out.push(`${words} spoken words in ${i.seconds} s is too fast: shorten the lines or choose a longer take.`);
  if (end === null) out.push("The script has no timing: start each line with its seconds, for example \"0-4s:\".");
  else if (end > i.seconds) out.push(`The script runs to ${end} s but the take lasts ${i.seconds} s: the end would be cut.`);
  if (i.mode === "references") out.push("The references guide the model: the framing may differ from your images. For an exact first frame, start from one image.");
  if (i.mode === "extend") out.push("Time the script from 0: it only covers the new part. Faces and voices can change a little at the join.");
  const sent = Math.ceil(sentVideoSeconds(i));
  if (sent > 0) out.push(`The ${sent} s of video you send count in the price, on top of the ${i.seconds} new seconds.${i.mode === "references" ? " Without a reference video, the take costs less." : ""}`);
  const mute = i.voices.filter((v) => !i.script.toLowerCase().includes(v.name.toLowerCase()));
  if (mute.length) out.push(`The script never names ${mute.map((v) => v.name).join(", ")}: the model cannot tell which lines use this voice.`);
  if (i.offscreen && i.voices.length < 2) out.push("The two voices can come out almost alike, even when the prompt asks for a difference. Listen to them first.");
  return out;
}
