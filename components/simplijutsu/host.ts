import { useEffect, useSyncExternalStore } from "react";
import { estimateRender, type RenderRequest, type StudioMode } from "@/lib/simplijutsu/config";
import { prepareFaceCrop } from "@/components/studio/swap-uploads";
import guides from "@/vendor/simplijutsu/guides.json";
import { HOST_CONTRACT_VERSION, type Host, type Recipe, type RunInput } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import type { StudioEngine } from "./engine";
import { chooseFile, clipStrip, readClip } from "./media";
import { RECIPES, sizeOf } from "./recipes";
import { createTexts } from "./texts";

const RECIPES_READY = { status: "ready", recipes: RECIPES };
const CUTOUT_READY = { offered: true, installed: true, bytes: null, progress: null };
const recipeOf = (mode: string) => RECIPES.find(recipe => recipe.mode === mode);

/** The pictures of a run. Swapping a person with one portrait adds its face as the second view, as our own swap does. */
export async function picturesFor(input: Pick<RunInput, "mode" | "pictures">, engine: StudioEngine, crop = prepareFaceCrop): Promise<string[]> {
  const paths = input.pictures.map(picture => picture.path);
  if (input.mode !== "people" || paths.length !== 1) return paths;
  const portrait = await (await fetch(engine.mediaUrl(paths[0]))).blob();
  const face = await crop(new File([portrait], paths[0].split("/").pop() ?? "portrait", { type: portrait.type }));
  return [...paths, await engine.addFile(face)];
}

export async function requestFor(input: RunInput, engine: StudioEngine, crop = prepareFaceCrop): Promise<RenderRequest> {
  return {
    mode: input.mode as StudioMode,
    clip: { path: input.clip.path, start: input.clip.start, seconds: input.clip.seconds },
    pictures: await picturesFor(input, engine, crop),
    sentence: input.sentence,
    size: sizeOf(recipeOf(input.mode), input.size),
    parts: recipeOf(input.mode)?.passesFor(input.clip.seconds) ?? 1,
    removeBackground: input.removeBackground,
    greenScreen: input.switches.greenScreen ?? false,
  };
}

/** Time and price of what the page is about to run. */
export const estimateFor = (input: Pick<RunInput, "mode" | "size" | "clip">, recipe: Recipe) => estimateRender(input.mode as StudioMode, sizeOf(recipe, input.size), input.clip.seconds);

/** What their editor needs from the site it lives in (hostContract.mjs), answered by AlphoGen. */
export function createHost(engine: StudioEngine, openGuide: (text: string) => void): Host {
  const addPicture = async (file: File) => ({ path: await engine.addFile(file), name: file.name });
  return {
    contractVersion: HOST_CONTRACT_VERSION,
    edition: "free",
    t: createTexts(engine.simulated),
    useRecipes: () => RECIPES_READY,
    useBackgroundRemoval: () => CUTOUT_READY,
    pickClip: () => chooseFile("video/*"),
    async probeClip(file) {
      if (typeof file === "string") throw new Error("Expected a file");
      const path = await engine.addFile(file);
      return { path, name: file.name, ...await readClip(file, engine.mediaUrl(path)), cuts: [] };
    },
    async pickPicture() {
      const file = await chooseFile("image/png,image/jpeg,image/webp");
      return file && addPicture(file);
    },
    attachPicture: addPicture,
    startRun: async input => ({ takeId: await engine.start(await requestFor(input, engine)) }),
    useRun(takeId) {
      useEffect(() => { if (takeId) engine.watch(takeId); }, [takeId]);
      const read = () => takeId ? engine.getRun(takeId) : null;
      return useSyncExternalStore(engine.subscribe, read, read);
    },
    cancelRun: takeId => engine.cancel(takeId),
    deleteTake: takeId => engine.remove(takeId),
    downloadTake(take) {
      const { path } = take as { path: string };
      const link = document.createElement("a");
      link.href = engine.downloadUrl(path); link.download = path.split("/").pop() ?? "essai.mp4";
      link.click();
    },
    useEstimate(input, recipe) {
      const estimate = input && recipe ? estimateFor(input, recipe) : null;
      return estimate && { minutes: Math.round(estimate.seconds / 6) / 10, gpuLabel: "H100" };
    },
    mediaUrl: path => engine.mediaUrl(path),
    clipStrip: (path, options) => clipStrip(engine.mediaUrl(path), options),
    openGuide: recipe => openGuide((guides as Record<string, string>)[recipe.mode] ?? ""),
    session: engine.session,
  };
}
