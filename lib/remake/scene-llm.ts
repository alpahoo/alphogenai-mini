/**
 * Describes the source clip and the new character, to fill the texts of the Remake page. Server only.
 * Goes through the Research LiteLLM gateway like the single-take director. Its answer is a draft: the
 * administrator reads and edits it, and it never starts anything.
 */
import { FPS, RemakeInputError, parseScene, timecode, type Scene } from "./config";

const DEFAULT_MODEL = "gemini-2.5-flash";
const TIMEOUT_MS = 90_000;
/** The frames shown on the contact sheet, as chosen by modal_app/remake/media.py. */
export const sheetFrames = (frames: number) => Array.from({ length: 12 }, (_, i) => Math.round((i * (frames - 1)) / 11));

export function sceneInstructions(frames: number): string {
  return `You prepare a video edit in which ONE person of a clip is replaced by another character.
Image 1 shows ONLY the person to replace. It is a contact sheet of the clip: 12 frames in reading order, each labelled "frame N". Their times: ${sheetFrames(frames).map(f => `frame ${f} = ${timecode(f)}`).join(", ")}. The clip has ${frames} frames at ${FPS} per second and ends at ${timecode(frames)}.
The images after it show ONLY the new character, who is a different person with different hair and clothes. Never mix the two.
Describe only what is visible. Never guess a name, an ethnicity or an identity. Write in plain English.
Answer with one JSON object and nothing else:
{
 "replaced": "the person to replace, by visible hair and clothes, starting with 'the' (max 25 words)",
 "character": "the new character: apparent age range, skin tone, eyes, eyebrows, freckles or marks, hair length, texture and colour, and for long hair on which side of the frame it falls in front of the shoulder, starting with 'a' (max 55 words)",
 "outfit": "the clothes seen on the new character in their own photos, with colour and fit, never the clothes of image 1 (max 25 words)",
 "remove": "what is seen on the replaced person and not on the new character: hair, clothes, then earrings or necklace if any. Comma separated, each without 'no' and each with its colour or texture, like 'short blond hair, red wool scarf'. Never write 'hair' alone (max 20 words)",
 "setting": "the place, the light, the kind of shot (max 40 words)",
 "action": "what the person does from start to end, with times written MM:SS.mmm taken from the list above, head direction as 'frame left' or 'frame right', hands, mouth open or closed, camera movement. Call the person <Subject 1>. Do not describe hair colour or clothes here. (max 180 words)",
 "sound": "likely ambience, or an empty string",
 "keyframes": [{"frame": N, "pose": "head direction, expression, mouth and hands in that frame, then where the new character's long hair falls (max 38 words)"}, {"frame": M, "pose": "same, for the second keyframe"}]
}
keyframes: N and M are two different frame numbers chosen from the contact sheet, where the face is sharp and not hidden. Look at the head direction in all 12 frames first. If the head turns to a side in any of them, give exactly 2 keyframes: one facing the camera, and one in profile where hair and hands cover the face the least. This second one is required: without it the side view of the new character would be invented. If the head never turns, give only 1. Never pick a frame where a hand covers the face.
The hair of the new character must fall on the same side of the frame in "character" and in every pose: each keyframe is painted separately, and a different side makes the hair jump in the video.`;
}

const words = (text: string) => text.toLowerCase().match(/[a-z]+/g) ?? [];
/** A draft that would harm the result: "hair" alone asks for a bald character, and an outfit can be copied from the wrong person. */
function withoutTraps(scene: Scene): Scene {
  const items = scene.remove.split(/,\s*/).map(item => item.replace(/^no\s+/i, "").replace(/[.\s]+$/, "")).filter(item => words(item).length > 1 || !/^(hair|clothes|clothing|skin|face|person|woman|man)?$/i.test(item));
  const worn = new Set(words(scene.outfit));
  const copied = items.some(item => words(item).every(word => worn.has(word)));
  // Left empty, the page asks for it before any picture.
  return { ...scene, remove: items.join(", "), outfit: copied ? "" : scene.outfit };
}

export function parseSceneReply(content: string, frames: number): Scene {
  const start = content.indexOf("{"), end = content.lastIndexOf("}");
  let value: unknown;
  try { value = JSON.parse(content.slice(start, end + 1)); } catch { throw new RemakeInputError("La description automatique est illisible. Relance-la, ou remplis les textes toi-même."); }
  const scene = withoutTraps(parseScene(value, frames));
  if (!scene.replaced && !scene.action) throw new RemakeInputError("La description automatique est vide. Relance-la, ou remplis les textes toi-même.");
  return scene;
}

export async function describeScene(images: { data: Buffer; mime: string }[], frames: number): Promise<Scene> {
  const url = process.env.RESEARCH_LLM_GATEWAY_URL, token = process.env.RESEARCH_LLM_SERVICE_TOKEN;
  if (!url || !token) throw new RemakeInputError("La description automatique n'est pas configurée. Tu peux remplir les textes toi-même.");
  let response: Response;
  try {
    response = await fetch(`${url.replace(/\/+$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        model: process.env.REMAKE_SCENE_MODEL || DEFAULT_MODEL, max_tokens: 6000, temperature: 0.2,
        messages: [{ role: "user", content: [
          { type: "text", text: sceneInstructions(frames) },
          ...images.flatMap((image, i) => [
            { type: "text", text: i ? `Image ${i + 1}: photo of the NEW character.` : "Image 1: contact sheet of the clip, with the person TO REPLACE." },
            { type: "image_url", image_url: { url: `data:${image.mime};base64,${image.data.toString("base64")}` } },
          ]),
        ] }],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch { throw new RemakeInputError("La description automatique n'a pas répondu à temps. Relance-la."); }
  if (!response.ok) throw new RemakeInputError(response.status === 429 ? "La description automatique est occupée : réessaie dans une minute." : `La description automatique a échoué (${response.status}).`);
  const data = await response.json().catch(() => null) as { choices?: { message?: { content?: string } }[] } | null;
  return parseSceneReply(data?.choices?.[0]?.message?.content ?? "", frames);
}
