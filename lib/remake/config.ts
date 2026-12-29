/** Viggle Remake: limits, texts and their checks. Used by the page and the server: no server module here. */
export const REMAKE_RUNTIME = "viggle-remake@1";
export const FPS = 24;
export const MAX_KEYFRAMES = 4;
export const MAX_PROMPT = 8000;
/** Metaso's own limit for a picture instruction. */
export const MAX_PAINT_PROMPT = 2000;
/** Per Metaso account, web and API together; then only an enterprise contract. Read in its documentation on 2026-12-28. */
export const METASO_FREE_IMAGES = 20;

export const PROVIDERS = {
  metaso: { label: "Metaso · MiniMax-H3-Image", price: "Gratuit, 20 images par compte au total" },
  modal: { label: "Ton Modal · MiniMax-H3-Image", price: "Un démarrage de GPU par clic, 1,56 $ au maximum ; environ 0,14 $ pour une image, 0,21 $ pour deux" },
  muapi: { label: "MuAPI · GPT Image 2", price: "Environ 0,09 crédit MuAPI par image" },
} as const;
export type Provider = keyof typeof PROVIDERS;
export const isProvider = (value: unknown): value is Provider => typeof value === "string" && Object.hasOwn(PROVIDERS, value);

export type Keyframe = { frame: number; pose: string };
/** Everything is written in English: the engines follow it better. */
export type Scene = {
  replaced: string; character: string; outfit: string; remove: string; setting: string; action: string; sound: string;
  keyframes: Keyframe[];
};
export type SceneText = Exclude<keyof Scene, "keyframes">;
export const SCENE_LIMITS: Record<SceneText, number> = { replaced: 200, character: 350, outfit: 200, remove: 200, setting: 300, action: 2000, sound: 200 };
const MAX_POSE = 250;

export type Media = { clip: string; full: string; sheet: string; photos: string[]; frames: number; width: number; height: number; cuts: number[] };
export type Alignment = { state: "ok" | "adjusted" | "unverified" | "off"; shift_px?: number; zoom?: number; left_px?: number };

export class RemakeInputError extends Error {}

export const timecode = (frame: number) => {
  const ms = Math.round((frame / FPS) * 1000);
  return `${String(Math.floor(ms / 60_000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
};
export const validFrames = (frames: number) => Number.isInteger(frames) && frames >= 90 && frames <= 243 && (frames - 5) % 17 === 0;

const oneLine = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
const bare = (text: string) => text.replace(/[.\s]+$/, "");

/** "a, b" becomes "no a, no b": a single "no" could be read as covering only the first item. */
const without = (text: string) => bare(text).split(/,\s*/).filter(Boolean).map(item => `no ${item.replace(/^no\s+/i, "")}`).join(", ");

/** Lenient reading (the page saves unfinished texts); `sceneProblems` says what is still missing. */
export function parseScene(value: unknown, frames: number): Scene {
  const source = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const texts = Object.fromEntries((Object.keys(SCENE_LIMITS) as SceneText[]).map(key => [key, oneLine(source[key], SCENE_LIMITS[key])])) as Record<SceneText, string>;
  const seen = new Set<number>();
  const keyframes = (Array.isArray(source.keyframes) ? source.keyframes : []).flatMap((item): Keyframe[] => {
    const raw = (item ?? {}) as Record<string, unknown>, frame = Number(raw.frame);
    if (!Number.isInteger(frame) || frame < 0 || frame >= frames || seen.has(frame)) return [];
    seen.add(frame);
    return [{ frame, pose: oneLine(raw.pose, MAX_POSE) }];
  }).slice(0, MAX_KEYFRAMES).sort((a, b) => a.frame - b.frame);
  return { ...texts, keyframes };
}

const LABELS: Partial<Record<SceneText, string>> = { replaced: "la personne à remplacer", character: "le nouveau personnage", outfit: "sa tenue", setting: "le décor", action: "ce qui se passe" };
export function sceneProblems(scene: Scene): string[] {
  const missing = (Object.keys(LABELS) as SceneText[]).filter(key => scene[key].length < 3).map(key => LABELS[key]!);
  if (!scene.keyframes.length) missing.push("au moins une image clé");
  if (scene.keyframes.some(k => k.pose.length < 3)) missing.push("la pose de chaque image clé");
  return missing;
}

/** Instruction for the picture editor: the wording of the trial validated on 2026-12-28, for any scene. */
export function buildPaintPrompt(scene: Scene, keyframe: Keyframe, photos: number): string {
  const refs = photos > 1 ? "<Picture 2> and <Picture 3>" : "<Picture 2>";
  const prompt = [
    `Edit <Picture 1>. Replace this person in <Picture 1>: ${bare(scene.replaced)}. The new person is the one shown in ${refs}, with exactly the same face as in ${refs}: ${bare(scene.character)}.`,
    `The new person wears ${bare(scene.outfit)}.`,
    scene.remove ? `Nothing remains of the previous person: ${without(scene.remove)}.` : "",
    `Pose, with exactly the same head angle as in <Picture 1>: ${sentence(keyframe.pose)}`,
    `Take only the identity and the hair from ${refs}, not the pose, light or background.`,
    `Keep everything else in <Picture 1> exactly identical: the position and size of the person in the frame, the shoulders, arms and hands, the camera angle, the light, the shadows, the colours and the background (${bare(scene.setting)}). Same framing, no crop and no zoom. Realistic photo with natural skin texture and visible pores.`,
  ].filter(Boolean).join(" ");
  if (prompt.length > MAX_PAINT_PROMPT) throw new RemakeInputError(`La consigne d'image dépasse ${MAX_PAINT_PROMPT} caractères (${prompt.length}) : raccourcis les descriptions.`);
  return prompt;
}

/** Six-section prompt of MiniMax H3, as recommended by Viggle: a description of the finished video, not an order. */
export function buildVideoPrompt(scene: Scene, media: Pick<Media, "frames">): string {
  const pictures = scene.keyframes.map((k, i) => ({ name: `<Picture ${i + 1}>`, at: timecode(k.frame), pose: k.pose }));
  const all = pictures.map(p => p.name).join(pictures.length > 2 ? ", " : " and ");
  const plural = pictures.length > 1;
  const end = timecode(media.frames), seconds = (media.frames / FPS).toFixed(1);
  const replaced = bare(scene.replaced), character = bare(scene.character), outfit = bare(scene.outfit), setting = bare(scene.setting);
  return [
    `subject_definitions:
<Video 1> is the source video for the editing task: one continuous ${seconds} s clip showing ${replaced}, in this setting: ${setting}.
${all} ${plural ? "are frames" : "is a frame"} of the target video: ${pictures.map(p => `${p.name} from [Shot 1] at ${p.at}`).join(", ")}.
<Subject 1> is the person in ${all}: ${character}, wearing ${outfit}. <Subject 1> takes the place of ${replaced} in <Video 1>.`,
    `summary:
[video editing + character replacement] The target video is an edited version of <Video 1> in which ${replaced} becomes <Subject 1>, looking exactly as in ${all}. The single continuous shot keeps the same setting, the same movements, the same camera and the same timing as <Video 1>. No other person is changed or added.`,
    `retention_analysis:
<Video 1> (source video editing): fully_preserved - the single shot [Shot 1] from 00:00.000 to ${end} with no cut, the framing, the camera movement, the setting (${setting}), the light, and the motion and timing of every gesture are copied frame for frame.
${pictures.map(p => `${p.name} (appears in [Shot 1]): reference - a frame of the target video. The person in it, their face, hair and clothes, and the background, framing and lighting are taken from ${p.name}.`).join("\n")}
<Subject 1> (appears in [Shot 1]): fully_preserved - ${character}, and ${outfit}, stay identical in every frame, whatever the angle of the head and while a hand passes in front.`,
    `detailed_description:
The target video is a realistic video with natural colours and natural skin texture.
[Shot 1] <Subject 1> is in this setting: ${setting}. ${sentence(scene.action)} ${pictures.map(p => `At ${p.at} <Subject 1> is exactly as in ${p.name}: ${sentence(p.pose)}`).join(" ")}
In every frame, from the first to the last, the person is this same <Subject 1> exactly as in ${all}${scene.remove ? `: ${without(scene.remove)}, no printed text and no logo at any moment` : ""}. Only this one person changes, and everything else stays as in <Video 1>.`,
    `overall_soundscape:
The source soundtrack continues throughout${scene.sound ? `: ${sentence(scene.sound)}` : "."}`,
    `non_diegetic_music:
N/A`,
  ].join("\n\n");
}

const SECTIONS = ["subject_definitions", "summary", "retention_analysis", "detailed_description", "overall_soundscape", "non_diegetic_music"];
/** The prompt can be edited on the page: what would make the render fail or ignore a picture is refused before any GPU. */
export function videoPromptProblems(prompt: string, pictures: number): string[] {
  const problems: string[] = [];
  if (prompt.length > MAX_PROMPT) problems.push(`Le texte dépasse ${MAX_PROMPT} caractères.`);
  const missing = SECTIONS.filter(section => !new RegExp(`^${section}:`, "m").test(prompt));
  if (missing.length) problems.push(`Sections manquantes : ${missing.join(", ")}.`);
  if (!prompt.includes("<Video 1>")) problems.push("Le texte doit parler de <Video 1>.");
  for (let i = 1; i <= MAX_KEYFRAMES; i++) {
    if (i <= pictures && !prompt.includes(`<Picture ${i}>`)) problems.push(`Le texte ne parle pas de <Picture ${i}>.`);
    if (i > pictures && prompt.includes(`<Picture ${i}>`)) problems.push(`Le texte parle de <Picture ${i}>, qui n'existe pas.`);
  }
  return problems;
}
