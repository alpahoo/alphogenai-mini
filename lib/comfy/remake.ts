import { graphHash, InputError, type Graph } from "./template";
import { FPS, MAX_KEYFRAMES, REMAKE_RUNTIME, validFrames, videoPromptProblems } from "@/lib/remake/config";

export type RemakeRun = { prompt: string; frames: number; seed: number; clipPath: string; painted: { path: string; frame: number }[] };

/** Everything that would fail or be ignored on the GPU is refused here. The paths come from the database, never from the page. */
export function resolveRemake(run: RemakeRun, owner: string) {
  const prompt = run.prompt.trim();
  const own = (path: string) => path.startsWith(`${owner}/remake/`) && !path.includes("..");
  if (!validFrames(run.frames)) throw new InputError("La durée de la vidéo préparée n'est pas acceptée");
  if (!Number.isInteger(run.seed) || run.seed < 0 || run.seed > 2 ** 32) throw new InputError("Le numéro de tirage est invalide");
  if (!run.painted.length || run.painted.length > MAX_KEYFRAMES) throw new InputError(`Choisis entre 1 et ${MAX_KEYFRAMES} images repeintes`);
  if (!own(run.clipPath) || !run.painted.every(image => own(image.path))) throw new InputError("Fichier inconnu");
  if (!run.painted.every((image, i) => image.frame >= 0 && image.frame < run.frames && (i === 0 || image.frame > run.painted[i - 1].frame))) throw new InputError("Une seule image repeinte par moment de la vidéo");
  const problems = videoPromptProblems(prompt, run.painted.length);
  if (problems.length) throw new InputError(problems.join(" "));
  // Record of the settings that make the video; the Modal runtime builds the full graph from the same values.
  const graph: Graph = {
    "3": { class_type: "RemakeKeyframeUntil", inputs: { keyframe_until: 0.9 } },
    "11": { class_type: "RemakeConditioning", inputs: { prompt, pins: run.painted.map(image => image.frame).join(", "), frames: run.frames, short_edge: 480 } },
    "12": { class_type: "RemakeNoise", inputs: { seed: run.seed } },
  };
  const params: Record<string, string | number> = {
    prompt, seconds: Math.round(run.frames / FPS), frames: run.frames, size: 480, seed: run.seed, clip_path: run.clipPath, painted_json: JSON.stringify(run.painted),
  };
  return { graph, hash: graphHash(graph), params, referencePath: null, variant: "swap", runtime: REMAKE_RUNTIME, template: REMAKE_RUNTIME };
}
