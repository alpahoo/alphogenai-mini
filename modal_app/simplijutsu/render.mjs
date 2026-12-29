// One render, start to finish, by SimpliJutsu's own code (src/comfy): the graphs, the parts of a
// long clip, the hand-off between parts, the background removal and the joining are theirs. Only
// the browser page is replaced: this process runs beside ComfyUI, so no tab has to stay open.
//
//   node render.mjs <SimpliJutsu checkout> <ComfyUI address> < job.json
//
// The job: { mode, clip: {file, start, seconds}, pictures: [file], sentence, size, removeBackground, greenScreen, seed }
// where each file is a name in ComfyUI's input/simplijutsu/uploads folder.
// Answers one JSON object per line: { progress }, then { result } or { error }.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The character swap version already approved for our own swap, in place of their v1. */
export const CHARACTER_LORA = { from: 'h3_character_swap_pro4500_1000.safetensors', to: 'h3_character_swap_v1.5.safetensors' };
const REPORT_MS = 5000;

const coded = (code, message = code) => Object.assign(new Error(message), { code });

/** Their workflow templates, as they are but for the character swap's file, which is written inside the people one. */
export async function template(getText, path) {
  const text = await getText(path);
  if (!path.endsWith('/video_simplijutsu_people.json')) return text;
  if (!text.includes(CHARACTER_LORA.from)) throw coded('SIMPLIJUTSU_TEMPLATE_CHANGED');
  return text.replaceAll(CHARACTER_LORA.from, CHARACTER_LORA.to);
}

/** The fields of a job as the input their editor gives its host (hostContract.mjs RunInput). */
export function runInput(job, recipe, shape) {
  const size = recipe.sizes.find((s) => s.label.split(' ')[0] === job.size);
  const { seconds, start } = job.clip;
  if (!size) throw coded('SIZE_NOT_SUPPORTED');
  if (!(seconds >= recipe.range.min && seconds <= recipe.range.max)) throw coded('SECONDS_OUT_OF_RANGE');
  if (!(start >= 0) || start + seconds > shape.seconds + 0.1) throw coded('CLIP_WINDOW_OUT_OF_RANGE');
  if (!job.pictures.length || job.pictures.length > recipe.slots) throw coded('PICTURE_COUNT_OUT_OF_RANGE');
  if (!Number.isSafeInteger(job.seed) || job.seed < 0) throw coded('INVALID_SEED');
  const handle = (file) => `input/simplijutsu/uploads/${file}`;
  return {
    mode: job.mode,
    recipeId: recipe.id,
    clip: { path: handle(job.clip.file), start, seconds, width: shape.width, height: shape.height, hasAudio: shape.hasAudio },
    pictures: job.pictures.map((file) => ({ path: handle(file) })),
    sentence: job.sentence,
    switches: job.greenScreen ? { greenScreen: true } : {},
    removeBackground: job.removeBackground,
    size: size.index,
    quality: null,
    seed: job.seed,
  };
}

/**
 * @param {string} root  the SimpliJutsu checkout, with its dependencies
 * @param {{fetch?: Function, WebSocket?: Function, base: string, report?: (progress: object) => void, now?: () => number}} deps
 * @returns {Promise<{handle: string, parts: number, seed: number}>}
 */
export async function render(root, job, { report = () => {}, now = Date.now, ...connection }) {
  const load = (file) => import(pathToFileURL(`${root}/src/${file}`).href);
  const [{ createComfyApi }, { createPromptWatcher }, { createComfyCutOuts }, { createComfyRunActions, createComfyRunStore },
    { createObjectInfoReader }, { recipesFromPack }, { holdsTakes }] = await Promise.all([
    'comfy/comfyApi.mjs', 'comfy/promptWatcher.mjs', 'comfy/cutOuts.mjs', 'comfy/runs.mjs', 'comfy/objectInfoReader.mjs', 'shared/recipes.mjs', 'comfy/prepare.mjs',
  ].map(load));

  const pack = JSON.parse(readFileSync(`${root}/packs/simplijutsu-pack.json`, 'utf8'));
  const recipes = recipesFromPack(pack);
  const recipe = recipes.find((r) => r.mode === job.mode);
  if (!recipe) throw coded('MODE_NOT_SUPPORTED');

  const comfy = createComfyApi(connection);
  const api = { ...comfy, getText: (path) => template(comfy.getText, path) };
  const clientId = 'alphogen';
  const watcher = createPromptWatcher({ api, clientId });
  const objectInfo = createObjectInfoReader(() => api.objectInfo());
  // The weights are already on the volume: nothing is ever downloaded during a render.
  const installs = {
    getState: () => ({ active: false }), activePreset: () => null, subscribe: () => () => {},
    start: async () => { throw coded('BACKGROUND_MODEL_MISSING'); },
  };
  const cutOuts = createComfyCutOuts({ api, watcher, objectInfo: objectInfo.read, installs, clientId });
  const runs = createComfyRunStore({ api, records: { put() {}, get: () => null, drop() {} }, watcher });
  const actions = createComfyRunActions({ api, pack, recipes, runs, objectInfo: objectInfo.read, cutOuts, t: (key) => key, clientId, document: null });

  try {
    const shape = await api.api('/simplijutsu/api/clip/probe', { handle: `input/simplijutsu/uploads/${job.clip.file}` });
    const input = runInput(job, recipe, shape);
    const parts = recipe.passesFor(input.clip.seconds);
    report({ part: 0, parts, percent: 0 });
    // Without these nodes their run would, without a word, render a long clip in one go, join its
    // parts less well, or leave the background in place.
    const classes = await objectInfo.read();
    if (parts > 1 && !(classes.has('MiniMaxH3AddGuide') && holdsTakes(classes))) throw coded('CHAIN_NODES_MISSING');
    if (input.removeBackground) {
      await cutOuts.startInstallIfNeeded();
      if (!cutOuts.getState().installed) throw coded('BACKGROUND_MODEL_MISSING');
    }
    const { takeId } = await actions.startRun(input, 'local');
    const state = await new Promise((resolve) => {
      let last = { at: 0, pass: 0 };
      const look = () => {
        const run = runs.getRun(takeId);
        if (run.status !== 'queued' && run.status !== 'running') return resolve(run);
        if (run.pass !== last.pass || now() - last.at >= REPORT_MS) {
          last = { at: now(), pass: run.pass };
          report({ part: run.pass, parts: run.passes, percent: Math.round(run.chunkProgress) });
        }
      };
      runs.subscribe(look);
      look();
    });
    if (state.status !== 'done') throw coded(state.error?.code ?? state.status, state.error?.message);
    if (state.passes !== parts) throw coded('PARTS_MISMATCH');
    return { handle: state.resultPath, parts, seed: job.seed };
  } finally {
    runs.dispose();
    watcher.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [root, base] = process.argv.slice(2);
  const write = (line) => process.stdout.write(`${JSON.stringify(line)}\n`);
  try {
    write({ result: await render(root, JSON.parse(readFileSync(0, 'utf8')), { base, report: (progress) => write({ progress }) }) });
  } catch (error) {
    write({ error: { code: String(error.code ?? 'failed'), message: String(error.message).slice(0, 2000) } });
    process.exitCode = 1;
  }
}
