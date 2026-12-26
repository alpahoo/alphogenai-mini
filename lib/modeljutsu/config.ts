export const MODELJUTSU_MAX_SECONDS = 10;
export const MODELJUTSU_MAX_CHARACTERS = 1;
export const MODELJUTSU_MAX_PROMPT = 8000;
/** Headings the nodes require in a prompt used as is (prompt maker off); without them the run fails after the GPU has started. */
export const MODELJUTSU_PROMPT_SECTIONS = ["subject_definitions", "summary", "retention_analysis", "detailed_description"] as const;

export function missingPromptSections(prompt: string): string[] {
  return MODELJUTSU_PROMPT_SECTIONS.filter(section => !new RegExp(`^${section}:`, "m").test(prompt));
}

/** Exactly what the runtime receives: the instruction with its options, or the full prompt untouched. */
export function modelJutsuPromptToSend(input: ModelJutsuPlanInput): string {
  return input.promptMaker ? buildModelJutsuPrompt(input) : input.sentence.trim();
}

export type ModelJutsuCharacter = {
  id: number;
  images: string[];
  bigFace: boolean;
  clothing: "reference" | "video";
  accessories: "reference" | "video";
};

export type ModelJutsuPlanInput = {
  sentence: string;
  seconds: number;
  size: 480 | 768;
  seed?: number;
  promptMaker: boolean;
  redrawEveryShot: boolean;
  smallFaces: boolean;
  characters: ModelJutsuCharacter[];
};

export function normalizeModelJutsuInput(input: ModelJutsuPlanInput): ModelJutsuPlanInput {
  return {
    ...input,
    sentence: input.sentence.trim(),
    seconds: Math.min(MODELJUTSU_MAX_SECONDS, Math.max(1, Math.round(input.seconds))),
    size: input.size === 480 ? 480 : 768,
    characters: input.characters.slice(0, MODELJUTSU_MAX_CHARACTERS).map((character, index) => ({
      ...character, id: index + 1, images: character.images.slice(0, 2),
    })),
  };
}

export function buildModelJutsuPrompt(input: ModelJutsuPlanInput): string {
  const normalized = normalizeModelJutsuInput(input);
  return [
    normalized.sentence || "Replace the selected person in the video with Character 1.",
    ...normalized.characters.map(character => `Character ${character.id} wears ${character.clothing === "video" ? "the clothes from the video" : "the clothes from the reference image"} and ${character.accessories === "video" ? "the accessories from the video" : "the accessories from the reference image"}.`),
    "Preserve the original video composition, camera, background, lighting, motion, and timing.",
    "Replace only the identified character(s); do not alter any other person or object.",
  ].join(" ");
}
