// The contract between the editor and whoever hosts it (SimpliGen, or the free
// app). The editor calls only these members and renders only these slots; it
// never imports a host module (see boundary.test.mjs).

export const HOST_CONTRACT_VERSION = 2;
// Version 2: the takeDestinations slot returns data, not a component.

export const EDITIONS = Object.freeze(['simpligen', 'free']);

/**
 * The error code `probeClip` and `attachPicture` reject with when the host cannot take a
 * dropped File (a host that hands out files only through its own picker). The host tells
 * the user how to choose the file instead, so the editor raises no notice of its own.
 */
export const DROP_UNSUPPORTED = 'drop_unsupported';

/** The error code `startRun` rejects with when a picture could not be cut out (no job was queued). */
export const BG_FAILED = 'bg_failed';
/** The error code `startRun` rejects with when the background removal model's download stopped. */
export const BG_DOWNLOAD_FAILED = 'bg_download_failed';

/**
 * The codes SimpliGen rejects a call with that a person can act on, taken from the host's
 * own list. They are written out here because only src/host may import the toolkit. Each has a sentence of its own.
 */
export const HOST_CODES = Object.freeze({
  BUSY: 'busy',
  NOT_INSTALLED: 'not_installed',
  NO_LOCAL_PATH: 'no_local_path',
  PLUGIN_UPDATED: 'plugin_updated',
  STORAGE_FULL: 'storage_full',
  MEDIA_FAILED: 'media_failed',
  TOO_MANY: 'too_many',
  NEEDS_CLICK: 'needs_click',
  TOO_LARGE: 'too_large',
  HOST_TIMEOUT: 'host_timeout',
});

/**
 * @typedef {Object} Recipe
 * @property {string} mode
 * @property {string} id
 * @property {string} name
 * @property {{min: number, max: number}} range
 * @property {number} slots
 * @property {Array<{index: number, label: string}>} sizes
 * @property {number} defaultSize
 * @property {Array<{id: string, default?: boolean}> | null} qualities
 * @property {string | null} credit
 * @property {'kept'|'new'} sound
 * @property {(seconds: number) => number} passesFor
 * @property {(seconds: number) => number} [runSecondsFor]  the seconds a run of a clip asks for
 *   (a host-side detail: a run that splits into parts asks for no more than the clip holds)
 * @property {boolean} cloud  Cloud runs this recipe (the host's cloud offer); the editor
 *   offers a Cloud way out only when this is true and the host has a cloud slot
 * @property {boolean} ready  the local models are ready, so "Run again" may start at once
 * @property {'setup'} [blocker]  set when the models are here and only ComfyUI's own setup (a
 *   node pack, a newer version) keeps the mode from running; absent for a missing model file
 * @property {boolean} [checking]  the host is still finding out whether they are; the
 *   mode waits (no run, no install) until it knows. Optional: absent means it knows
 */

/**
 * @typedef {Object} ClipInfo
 * @property {string} path
 * @property {string} name
 * @property {number} seconds
 * @property {number} width
 * @property {number} height
 * @property {boolean} hasAudio
 * @property {number[]} cuts
 */

/**
 * What runInputFor(state, recipe) returns.
 * @typedef {Object} RunInput
 * @property {string} mode
 * @property {string} recipeId
 * @property {{path: string, start: number, seconds: number, width: number, height: number, hasAudio: boolean}} clip
 * @property {Array<{path: string, characterId?: string}>} pictures
 * @property {string} sentence
 * @property {{greenScreen?: boolean}} switches  the preset's own switches
 * @property {boolean} removeBackground  the host cuts the pictures out first, when it offers
 *   background removal (useBackgroundRemoval); always false in a mode without it
 * @property {*} size
 * @property {*} quality
 * @property {null} seed
 */

/**
 * `chunkProgress` is 0..100 within the current pass.
 * @typedef {Object} RunState
 * @property {'queued'|'running'|'done'|'failed'|'cancelled'|'lost'} status  'lost': the host cannot find the run
 * @property {'local'|'cloud'} where
 * @property {number} pass
 * @property {number} passes
 * @property {number} chunkProgress
 * @property {number} elapsedMs
 * @property {string} phaseLabel
 * @property {string | null} resultPath
 * @property {{code: string, message: string} | null} error
 * @property {boolean} cancellable
 */

/**
 * Members ending in `use...` are React hooks by contract.
 * @typedef {Object} Host
 * @property {number} contractVersion
 * @property {'simpligen'|'free'} edition
 * @property {(key: string, fallback?: string, vars?: object) => string} t
 * @property {() => {status: string, recipes: Recipe[]}} useRecipes
 * @property {() => Promise<File|string|null>} pickClip
 * @property {(fileOrPath: File|string) => Promise<ClipInfo>} probeClip  may reject with code DROP_UNSUPPORTED for a File
 * @property {() => Promise<{path: string, name: string} | null>} pickPicture
 * @property {(file: File) => Promise<{path: string, name: string}>} attachPicture  may reject with code DROP_UNSUPPORTED
 * @property {(input: RunInput, where: 'local'|'cloud') => Promise<{takeId: string}>} startRun
 *   may reject with code BG_FAILED or BG_DOWNLOAD_FAILED when `input.removeBackground` is set.
 *   The editor calls it straight from the Run click, with no await before it: a host may
 *   start a download there, which needs the click
 * @property {(takeId: string) => RunState | null} useRun
 * @property {(takeId: string) => Promise<void>} cancelRun  rejects when the run could not be stopped
 * @property {(takeId: string) => Promise<void>} deleteTake
 * @property {(take: object) => void} downloadTake
 * @property {(input: RunInput, recipe: Recipe) => {minutes: number, gpuLabel: string} | null} useEstimate
 * @property {(path: string) => string} mediaUrl
 * @property {(path: string, opts: {count: number, height: number}) => Promise<{url: string, count: number, tileWidth: number, tileHeight: number} | null>} [clipStrip]
 *   optional: the clip's frames side by side in one picture, for the timeline
 * @property {() => ({n: number, handle: string} | null)} [useIncomingClip]
 *   optional React hook: the latest clip the host handed over (SimpliGen's Send to), `n`
 *   counting hand-overs from 1; the editor loads it like a picked clip (probeClip, then the
 *   consent), waits while a run goes, and loads only the newest when the run ends
 * @property {() => {offered: boolean, installed: boolean, bytes: number|null, progress: number|null}} [useBackgroundRemoval]
 *   optional React hook: the host's background removal. `offered` false (or no member at
 *   all) hides the Remove background switch; `bytes` is the model's one-time download,
 *   null when unknown; `progress` (0 to 1) is set while that download runs
 * @property {(text: string) => Promise<unknown>} [copyText]
 *   optional: copy text to the clipboard through the host (a plugin page may not use the
 *   clipboard itself). Called straight from a click, with no await before it; rejects when
 *   the host cannot copy, and the editor then tries the clipboard and then selects the text
 * @property {(recipe: Recipe) => void} openGuide
 * @property {{load: () => (object | null), save: (obj: object) => void}} session
 */

/**
 * Each slot is `(ctx) => ReactNode`; all are optional (empty in the free app).
 * Contexts: runCloud({ recipe, input, onRun, disabled }), pictureSources({ mode, slot, onPick, disabled }),
 * modelsArea({ recipe, input, onRunLocal, runLabel, disabled, announce }),
 * takeDestinations({ take }) -> Array<{ id: string, label: string, onSelect: () => void }>
 * (DATA, so it is called as a plain function and must not use hooks: the host gathers what
 * it needs before building its slots; one item is drawn as a quiet button with its own
 * label, several as a Send to menu; an empty array draws nothing),
 * shell({ children }). `input` is null until a clip is loaded. `disabled` is true when no
 * run can start (no clip, consent, too short, running, starting); a run with an input still
 * missing is NOT disabled: its click marks what is missing. `announce(text)` speaks in the
 * editor's polite live region (the models area says "install done" through it).
 * @typedef {Object} Slots
 * @property {Function} [shell]
 * @property {Function} [runCloud]
 * @property {Function} [pictureSources]
 * @property {Function} [modelsArea]
 * @property {(ctx: {take: object}) => Array<{id: string, label: string, onSelect: () => void}>} [takeDestinations]
 */

const isFn = (v) => typeof v === 'function';

const CHECKS = [
  ['contractVersion', (v) => v === HOST_CONTRACT_VERSION],
  ['edition', (v) => EDITIONS.includes(v)],
  ['t', isFn],
  ['useRecipes', isFn],
  ['pickClip', isFn],
  ['probeClip', isFn],
  ['pickPicture', isFn],
  ['attachPicture', isFn],
  ['startRun', isFn],
  ['useRun', isFn],
  ['cancelRun', isFn],
  ['deleteTake', isFn],
  ['downloadTake', isFn],
  ['useEstimate', isFn],
  ['mediaUrl', isFn],
  ['openGuide', isFn],
  ['session', (v) => v !== null && typeof v === 'object' && isFn(v.load) && isFn(v.save)],
];

/** The contract's member names in declared order. */
export const HOST_MEMBERS = Object.freeze(CHECKS.map(([name]) => name));

/** Names of missing or wrong-typed members, in declared order; empty when valid. */
export function assertHost(host) {
  const h = host !== null && typeof host === 'object' ? host : {};
  return CHECKS.filter(([name, ok]) => !ok(h[name])).map(([name]) => name);
}

const SLOT_NAMES = ['shell', 'runCloud', 'pictureSources', 'modelsArea', 'takeDestinations'];

/** Names of slots that are present but not functions (a slot may be absent or null). */
export function assertSlots(slots) {
  const s = slots !== null && typeof slots === 'object' ? slots : {};
  return SLOT_NAMES.filter((name) => s[name] != null && !isFn(s[name]));
}
