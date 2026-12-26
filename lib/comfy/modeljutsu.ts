import { graphHash, type Graph, InputError } from "./template";
import { missingPromptSections, MODELJUTSU_MAX_PROMPT, MODELJUTSU_MAX_SECONDS } from "@/lib/modeljutsu/config";

const PATH = /^[a-zA-Z0-9_-]+\/modeljutsu\/[a-f0-9-]+\.(mp4|mov|webm|png|jpg|jpeg|webp)$/i;
type Character = { id: number; paths: string[]; bigFace?: boolean; clothing?: "video" | "reference"; accessories?: "video" | "reference" };

function ownedPath(value: unknown, owner: string): string {
  if (typeof value !== "string" || !value.startsWith(`${owner}/modeljutsu/`) || value.includes("..") || !PATH.test(value)) throw new InputError("Invalid Model Jutsu input file");
  return value;
}

export function resolveModelJutsu(input: unknown, owner: string) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new InputError("Invalid parameters");
  const source = input as Record<string, unknown>;
  if (typeof source.prompt !== "string" || source.prompt.trim().length < 3 || source.prompt.length > MODELJUTSU_MAX_PROMPT) throw new InputError(`Prompt must contain 3–${MODELJUTSU_MAX_PROMPT} characters`);
  if (source.prompt_maker === false) {
    const missing = missingPromptSections(source.prompt);
    if (missing.length) throw new InputError(`Without prompt maker, the prompt needs these sections: ${missing.join(", ")}`);
  }
  const seconds = Number(source.seconds), size = Number(source.size), seed = Number(source.seed);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > MODELJUTSU_MAX_SECONDS) throw new InputError(`Model Jutsu duration must be between 1 and ${MODELJUTSU_MAX_SECONDS} seconds`);
  if (size !== 480 && size !== 768) throw new InputError("Model Jutsu size must be 480 or 768");
  if (!Number.isInteger(seed) || seed < 0 || seed > 2 ** 48) throw new InputError("Invalid seed");
  const videoPath = ownedPath(source.source_video_path, owner);
  let characters: Character[];
  try { characters = JSON.parse(String(source.character_images_json)); } catch { throw new InputError("Invalid character references"); }
  if (!Array.isArray(characters) || characters.length !== 1) throw new InputError("Model Jutsu currently supports exactly 1 character");
  const graph: Graph = {
    "1": { class_type: "LoadVideo", inputs: { file: "source.mp4" } },
    "5": { class_type: "ModelJutsuCharacters", inputs: { big_face_1: false, big_face_2: false, big_face_3: false, big_face_4: false } },
    "6": { class_type: "ModelJutsuPlan", inputs: { video: ["1", 0], characters: ["5", 0], writer: ["7", 0], prompt_maker: source.prompt_maker !== false, text: source.prompt.trim(), size: String(size), seconds } },
    "7": { class_type: "CLIPLoader", inputs: { clip_name: "qwen3.8_27b_wxa8_gptq.safetensors", type: "stable_diffusion", device: "default" } },
    "8": { class_type: "UNETLoader", inputs: { unet_name: "minimax_h3_ref2va_pruned_int8_convrot.safetensors", weight_dtype: "default" } },
    "9": { class_type: "LoraLoaderModelOnly", inputs: { model: ["8", 0], strength_model: 1, lora_name: "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors" } },
    "10": { class_type: "LoraLoaderModelOnly", inputs: { model: ["9", 0], strength_model: 1, lora_name: "h3_character_swap_v1.5.safetensors" } },
    "11": { class_type: "CLIPLoader", inputs: { clip_name: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", type: "minimax", device: "default" } },
    "12": { class_type: "VAELoader", inputs: { vae_name: "minimax_h3_video_vae_fp16.safetensors" } },
    "13": { class_type: "VAELoader", inputs: { vae_name: "minimax_h3_audio_vae_fp32.safetensors" } },
    "14": { class_type: "ModelJutsuSwap", inputs: { plan: ["6", 0], model: ["10", 0], clip: ["11", 0], vae: ["12", 0], audio_vae: ["13", 0], steps: 8, seed, redraw_every_shot: source.redraw_every_shot === true, single_take: source.single_take !== false } },
    "16": { class_type: "SaveVideo", inputs: { video: ["14", 0], filename_prefix: "modeljutsu/swap", format: "auto", "format.codec": "auto" } },
  };
  let imageCount = 0;
  const normalized: Character[] = [];
  for (let index = 0; index < characters.length; index++) {
    const character = characters[index];
    if (!character || character.id !== index + 1 || !Array.isArray(character.paths) || character.paths.length < 1 || character.paths.length > 2) throw new InputError("Invalid character references");
    const paths = character.paths.map(path => ownedPath(path, owner)); imageCount += paths.length;
    if (imageCount > 9) throw new InputError("Model Jutsu accepts at most 9 reference images");
    graph["5"].inputs[`big_face_${index + 1}`] = false;
    paths.forEach((_, photoIndex) => {
      const nodeId = String(20 + index * 2 + photoIndex), name = `character_${index + 1}_${photoIndex + 1}.png`;
      graph[nodeId] = { class_type: "LoadImage", inputs: { image: name } };
      graph["5"].inputs[`character_${index + 1}.${photoIndex === 0 ? `character ${index + 1}` : `character ${index + 1} - image ${photoIndex + 1}`}`] = [nodeId, 0];
    });
    normalized.push({ ...character, paths, bigFace: false });
  }
  const params: Record<string, string | number> = { prompt: source.prompt.trim(), seconds, size, seed, prompt_maker: source.prompt_maker === false ? "false" : "true", redraw_every_shot: source.redraw_every_shot === true ? "true" : "false", single_take: source.single_take === false ? "false" : "true", small_faces: "false", source_video_path: videoPath, character_images_json: JSON.stringify(normalized) };
  return { graph, hash: graphHash(graph), params, referencePath: null, variant: "swap", runtime: "modeljutsu-video@1", template: "modeljutsu@1" };
}
