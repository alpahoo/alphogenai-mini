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
    label: "Avancée lente",
    prompt: "one very slow, smooth cinematic push-in on a dolly toward the main character, with a barely perceptible handheld breathing, from the framing of the input image to a chest-up shot",
  },
  drift: {
    label: "À la main, légère",
    prompt: "an almost still camera held by hand, with a barely perceptible breathing movement; the framing stays that of the input image",
  },
  pull_out: {
    label: "Recul lent",
    prompt: "one very slow, smooth cinematic pull-out on a dolly away from the main character, starting from the framing of the input image",
  },
  still: { label: "Fixe", prompt: "a locked camera on a tripod; the framing stays exactly that of the input image" },
} as const;
export type CameraKey = keyof typeof CAMERAS;

export const LANGUAGES = { fr: "French", en: "English", es: "Spanish", de: "German", it: "Italian", pt: "Portuguese" } as const;
export type LanguageKey = keyof typeof LANGUAGES;

export const TAKE_MODES = ["image", "references", "extend"] as const;
export type TakeMode = (typeof TAKE_MODES)[number];
export const TAKE_ASPECTS = ["16:9", "9:16"] as const;

export const TAKE_PROVIDERS = { muapi: "MuAPI", metaso: "Metaso" } as const;
export type TakeProvider = keyof typeof TAKE_PROVIDERS;

/** `note` tells the model what to take from the file: "VINCENT's face and suit". */
export interface TakeReference { url: string; note: string }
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
  if (required && !clean) throw new TakeInputError(`${label} : à remplir.`);
  if (clean.length > max) throw new TakeInputError(`${label} : ${max} caractères au maximum.`);
  return clean;
}

function choice<T extends string | number>(value: unknown, allowed: readonly T[], label: string): T {
  if (!allowed.includes(value as T)) throw new TakeInputError(`${label} : choisissez parmi ${allowed.join(", ")}.`);
  return value as T;
}

function list(value: unknown, label: string, max: number): Record<string, unknown>[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TakeInputError(`${label} : une liste est attendue.`);
  if (value.length > max) throw new TakeInputError(`${label} : ${max} au maximum.`);
  return value.map((item) => (item && typeof item === "object" ? item as Record<string, unknown> : {}));
}

/** One line, and no quotation marks: they would read as spoken words. */
const oneLine = (value: string) => value.replace(/["“”«»]/g, "'").replace(/\s+/g, " ").replace(/[.\s]+$/, "");

const references = (value: unknown, label: string, max: number): TakeReference[] =>
  list(value, label, max).map((item, i) => ({
    url: text(item.url, `${label} ${i + 1}`, MAX_URL, true),
    note: oneLine(text(item.note, `${label} ${i + 1}, ce qu'il faut en prendre`, MAX_NOTE, true)),
  }));

/** Without it the price would be wrong, so nothing can be sent. */
function videoSeconds(value: unknown, label: string): number {
  const seconds = Number(value);
  if (!(seconds > 0) || !Number.isFinite(seconds)) throw new TakeInputError(`${label} : sa durée est illisible, donc son prix aussi. Utilisez un fichier MP4 (H.264).`);
  return seconds;
}

function parseVideos(value: unknown): TakeVideo[] {
  const raw = list(value, "Vidéo de référence", MAX_VIDEOS);
  return references(value, "Vidéo de référence", MAX_VIDEOS).map((r, i) => ({ ...r, seconds: videoSeconds(raw[i].seconds, `Vidéo de référence ${i + 1}`) }));
}

function parseVoices(value: unknown): TakeVoice[] {
  const voices = list(value, "Voix", MAX_VOICES).map((item, i) => {
    const seconds = Number(item.seconds);
    if (!(seconds >= VOICE_MIN_SECONDS)) throw new TakeInputError(`Voix ${i + 1} : l'enregistrement doit durer au moins ${VOICE_MIN_SECONDS} secondes.`);
    return { url: text(item.url, `Voix ${i + 1}`, MAX_URL, true), name: oneLine(text(item.name, `Voix ${i + 1}, à qui elle est`, MAX_NAME, true)), seconds };
  });
  if (sumSeconds(voices) > VOICES_MAX_TOTAL_SECONDS) {
    throw new TakeInputError(`Les enregistrements de voix ne doivent pas dépasser ${VOICES_MAX_TOTAL_SECONDS} secondes au total.`);
  }
  if (new Set(voices.map((v) => v.name.toLowerCase())).size !== voices.length) throw new TakeInputError("Deux voix portent le même nom.");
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
  const mode = choice(body.mode, TAKE_MODES, "Point de départ");
  const refs = mode === "references";
  const provider = choice(body.provider ?? "muapi", Object.keys(TAKE_PROVIDERS) as TakeProvider[], "Fournisseur");
  if (provider === "metaso" && mode === "extend") throw new TakeInputError("Metaso ne sait pas continuer une vidéo : choisissez MuAPI.");
  const images = refs ? references(body.images, "Image de référence", MAX_IMAGES) : [];
  const videos = refs ? parseVideos(body.videos) : [];
  const voices = refs ? parseVoices(body.voices) : [];
  if (refs && images.length + videos.length === 0) throw new TakeInputError("Ajoutez au moins une image ou une vidéo de référence.");
  if (provider === "metaso" && sumSeconds(videos) > METASO_VIDEOS_MAX_SECONDS) {
    throw new TakeInputError("Metaso accepte 45 secondes de vidéos de référence au total.");
  }
  if (voices.length > 0 && body.voices_agreed !== true) {
    throw new TakeInputError("Confirmez que chaque voix est la vôtre, ou que son propriétaire est d'accord.");
  }
  return {
    provider, mode, images, videos, voices,
    voices_agreed: voices.length > 0,
    image_url: mode === "image" ? text(body.image_url, "Image de départ", MAX_URL, true) : "",
    video_url: mode === "extend" ? text(body.video_url, "Vidéo à continuer", MAX_URL, true) : "",
    video_seconds: mode === "extend" ? videoSeconds(body.video_seconds, "Vidéo à continuer") : 0,
    aspect: refs ? choice(body.aspect, TAKE_ASPECTS, "Format") : "16:9",
    scene: text(body.scene, "Scène", MAX_SCENE, true),
    offscreen: text(body.offscreen, "Personne hors champ", MAX_OFFSCREEN, false),
    script: text(body.script, "Script", MAX_SCRIPT, true),
    camera: choice(body.camera, Object.keys(CAMERAS) as CameraKey[], "Caméra"),
    language: choice(body.language, Object.keys(LANGUAGES) as LanguageKey[], "Langue"),
    seconds: choice(body.seconds, TAKE_SECONDS, "Durée"),
    resolution: choice(body.resolution, TAKE_RESOLUTIONS, "Définition"),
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
  if (i.mode === "image") return `START FRAME: exactly the input image. ${i.scene}`;
  if (i.mode === "extend") {
    return `CONTINUATION: the action goes on from the exact last frame of the input video, in the same shot, without a cut, a jump or a pause. The same people keep the same faces and the same voices. ${i.scene}`;
  }
  const refs = [
    ...i.images.map((r, n) => `${named(i, "Image", n)}: ${r.note}.`),
    ...i.videos.map((r, n) => `${named(i, "Video", n)}: ${r.note}.`),
  ];
  return `REFERENCES: ${refs.join(" ")}\n\nSCENE: ${i.scene}`;
}

export function buildTakePrompt(i: TakeInputs): string {
  const source = i.mode === "references" ? "the reference images" : i.mode === "extend" ? "the input video" : "the input image";
  const samples = i.voices.length
    ? ` ${i.voices.map((v, n) => `${named(i, "Audio", n)} is the voice of ${v.name}: every line of ${v.name} is in the voice of Audio${n + 1}, from the very first word.`).join(" ")} Take only the voice from these recordings, never their words${i.voices.length > 1 ? ", and never swap the voices" : ""}.`
    : "";
  const voices = i.offscreen
    ? ` The person off camera is only heard: ${i.offscreen.replace(/[.\s]+$/, "")}. This voice is clearly different from the main character's. While it speaks, the main character's mouth stays closed and they listen.`
    : "";
  const side = i.offscreen
    ? " It always stays on the main character's side, never turns around, and the face of the person off camera is never shown."
    : " It never turns around.";
  return [
    `${i.mode === "extend" ? `The next ${i.seconds} seconds of one single continuous take.` : `One single continuous ${i.seconds}-second take.`} No cut, no dissolve, no shot change, no angle change. Naturalistic cinema, restrained acting.`,
    opening(i),
    `CAMERA: ${CAMERAS[i.camera].prompt.replace("the input image", FRAMING[i.mode])}.${side} Faces, hair, clothes, set and light stay exactly as in ${source}.`,
    `VOICES, in ${LANGUAGES[i.language]}: only the words in quotation marks are spoken, word for word, nothing added, nothing repeated. Each character keeps the same voice, with tight lip sync. Real silences between the lines.${samples}${voices}`,
    i.script,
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
  if (words === 0) out.push("Aucune réplique entre guillemets : personne ne parlera, ou le modèle inventera des mots.");
  else if (words / i.seconds > MAX_WORDS_PER_SECOND) out.push(`${words} mots à dire en ${i.seconds} s, c'est trop rapide : raccourcissez les répliques ou choisissez une prise plus longue.`);
  if (end === null) out.push("Le script n'a pas de minutage : commencez chaque ligne par ses secondes, par exemple « 0-4s: ».");
  else if (end > i.seconds) out.push(`Le script va jusqu'à ${end} s mais la prise dure ${i.seconds} s : la fin serait coupée.`);
  if (i.mode === "references") out.push("Les références guident le modèle : le cadrage peut différer de vos images. Pour une première image exacte, partez d'une seule image.");
  if (i.mode === "extend") out.push("Minutez le script à partir de 0 : il ne couvre que la nouvelle partie. Les visages et les voix peuvent changer un peu au raccord.");
  const sent = Math.ceil(sentVideoSeconds(i));
  if (sent > 0) out.push(`Les ${sent} s de vidéo envoyées comptent dans le prix, en plus des ${i.seconds} nouvelles secondes.${i.mode === "references" ? " Sans vidéo de référence, la prise coûte moins cher." : ""}`);
  const mute = i.voices.filter((v) => !i.script.toLowerCase().includes(v.name.toLowerCase()));
  if (mute.length) out.push(`Le script ne nomme jamais ${mute.map((v) => v.name).join(", ")} : le modèle ne peut pas savoir quelles répliques utilisent cette voix.`);
  if (i.offscreen && i.voices.length < 2) out.push("Les deux voix peuvent se ressembler beaucoup, même quand le texte demande une différence. Écoutez bien le résultat.");
  return out;
}
