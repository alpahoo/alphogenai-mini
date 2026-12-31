import { randomInt } from "node:crypto";
import { graphHash, InputError, type Graph } from "./template";
import { FILE_TYPES, LIMITS, MAX_SENTENCE, MIN_SECONDS, SIMPLIJUTSU_RUNTIME, SWITCHED_OFF, timeLimit, type StudioMode } from "@/lib/simplijutsu/config";

const VIDEO = Object.entries(FILE_TYPES).filter(([mime]) => mime.startsWith("video/")).map(([, ext]) => ext);
const IMAGE = Object.entries(FILE_TYPES).filter(([mime]) => mime.startsWith("image/")).map(([, ext]) => ext);

/** A file of this administrator, sent by the upload route. */
export function ownFile(path: unknown, owner: string, extensions = [...VIDEO, ...IMAGE]): path is string {
  const [folder, app, name, ...rest] = typeof path === "string" ? path.split("/") : [];
  return folder === owner && app === "simplijutsu" && !rest.length && new RegExp(`^[a-f0-9-]{36}\\.(${extensions.join("|")})$`).test(name ?? "");
}

/** The engine's own time limits, plus the wait for a GPU and the transfers around them (simplijutsu_app.py `broker`). */
export const deadlineSeconds = (size: string, seconds: number) => timeLimit(size, seconds) + 180 + 20 + 120 + 300;

const milliseconds = (value: number) => Math.round(value * 1000) / 1000;

/** Everything that would fail on the GPU is refused here. The graph itself is built by SimpliJutsu's code, on Modal. */
export function resolveSimplijutsu(input: unknown, owner: string) {
  const source = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const clip = (source.clip && typeof source.clip === "object" ? source.clip : {}) as Record<string, unknown>;
  const limits = typeof source.mode === "string" && Object.hasOwn(LIMITS, source.mode) ? LIMITS[source.mode as StudioMode] : null;
  if (!limits) throw new InputError("Fonction inconnue");
  if (SWITCHED_OFF.includes(source.mode as string)) throw new InputError("Cette fonction est désactivée");
  if (typeof clip.start !== "number" || !Number.isFinite(clip.start) || clip.start < 0) throw new InputError("Extrait invalide");
  if (typeof clip.seconds !== "number") throw new InputError("Extrait invalide");
  const start = milliseconds(clip.start), seconds = milliseconds(clip.seconds);
  if (!(seconds >= MIN_SECONDS && seconds <= limits.longest)) throw new InputError(`L'extrait doit durer entre ${MIN_SECONDS} et ${limits.longest} s`);
  if (typeof source.size !== "string" || !limits.sizes.includes(source.size)) throw new InputError("Taille inconnue");
  const sentence = typeof source.sentence === "string" ? source.sentence.trim() : "";
  if (!sentence || sentence.length > MAX_SENTENCE) throw new InputError("La description est vide ou trop longue");
  if (typeof source.removeBackground !== "boolean" || typeof source.greenScreen !== "boolean") throw new InputError("Réglage invalide");
  const pictures = Array.isArray(source.pictures) ? source.pictures : [];
  if (pictures.length < 1 || pictures.length > limits.pictures) throw new InputError("Nombre d'images invalide");
  if (!ownFile(clip.path, owner, VIDEO) || !pictures.every(path => ownFile(path, owner, IMAGE))) throw new InputError("Fichier inconnu : ajoute-le de nouveau");

  const fields = {
    mode: source.mode as string, start, seconds, sentence, size: source.size, remove_background: source.removeBackground, green_screen: source.greenScreen,
    seed: randomInt(0, 2 ** 31),
  };
  // `prompt` is what the Studio's history shows; the rest is read by the engine (`job_from`).
  const params = { prompt: sentence, ...fields, clip_path: clip.path, pictures_json: JSON.stringify(pictures) };
  const graph: Graph = { "1": { class_type: "SimpliJutsuRun", inputs: { ...fields, pictures: pictures.length } } };
  return { graph, hash: graphHash(graph), params, runtime: SIMPLIJUTSU_RUNTIME, deadline: deadlineSeconds(source.size, seconds) };
}
