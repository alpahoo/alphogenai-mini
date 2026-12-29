// The studio's screen state. Pure: no IPC, no clock (times arrive in events).
// The views read this state; no state rule lives in a view.

import { MODES, MODE_ORDER } from './modes.mjs';
import { clampTrim, initialTrim, longestShot, runSeconds } from './clipMath.mjs';

export const STATE_VERSION = 1;
export const SENTENCE_MAX = 500;
export const SHORTEST_CLIP_SECONDS = 4;
export const COMPARE_VIEWS = Object.freeze(['slider', 'take']);

// While a run is going only these events change the state: looking at takes,
// the run's own outcome, the undo timer and a restored session. Every input
// (clip, mode, pictures, sentence, settings, trim, deleting) waits.
const ALLOWED_WHILE_RUNNING = new Set([
  'COMPARE_SET', 'COMPARE_VIEW_SET', 'TAKE_SELECTED', 'TAKE_KEPT_TOGGLED',
  'RUN_FINISHED', 'RUN_FAILED', 'RUN_CANCELLED',
  'UNDO_DELETE', 'UNDO_EXPIRED', 'SESSION_RESTORED',
]);

// The permission for the people in the pictures is part of the one consent at the clip,
// so a picture asks nothing of its own. Remove background starts on: a picture's own
// backdrop leaks into the swap. Only a mode that removes it reads it (runInputFor).
const emptyInputs = () => ({ pictures: [], sentence: '', greenScreen: false, removeBackground: true });

export function initialStudioState() {
  return {
    v: STATE_VERSION,
    screen: 'empty',
    mode: 'people',
    clip: null,
    trim: null,
    inputs: Object.fromEntries(MODE_ORDER.map((id) => [id, emptyInputs()])),
    // snap: trim handles snap to whole seconds, the clip's ends and cuts (TrimTimeline).
    settings: { open: false, size: null, quality: null, snap: true },
    attempted: false,
    run: null,
    takes: [],
    selectedTakeId: null,
    compare: { position: MODES.people.compareStart, view: 'slider' },
    problem: null,
    // Keep the cuts was chosen: the hard cut banner (derived from the trim) stays away.
    cutsKept: false,
    undo: null,
  };
}

const rangeOf = (state) => MODES[state.mode].range;
const hasConfirmedClip = (state) => state.screen === 'loaded' || state.screen === 'takes';
const afterRunScreen = (takes) => (takes.length ? 'takes' : 'loaded');

function clipProblem(clip) {
  if (clip.seconds < SHORTEST_CLIP_SECONDS) return { kind: 'tooShort' };
  return null;
}

function withModeInputs(state, change) {
  const current = state.inputs[state.mode];
  return { ...state, inputs: { ...state.inputs, [state.mode]: { ...current, ...change(current) } } };
}

function setTrim(state, trim) {
  if (!state.clip || !trim) return state;
  return { ...state, trim: clampTrim(trim, state.clip.seconds, rangeOf(state)) };
}

// A different clip clears each sentence that names something in the old one: "the
// woman running" points at nobody in a clip of a woman talking, and the model then
// swaps nobody. The pictures stay, a character fits any clip.
function inputsForClip(inputs, previous, next) {
  if (previous?.path === next.path) return inputs;
  return Object.fromEntries(Object.entries(inputs).map(([id, current]) =>
    [id, MODES[id]?.sentenceNamesClip ? { ...current, sentence: '' } : current]));
}

const onClipLoaded = (state, { clip }) => {
  if (!clip) return state;
  return {
    ...state,
    inputs: inputsForClip(state.inputs, state.clip, clip),
    screen: 'consent',
    clip: { ...clip, cuts: Array.isArray(clip.cuts) ? [...clip.cuts] : [] },
    trim: initialTrim(clip.seconds, rangeOf(state)),
    // The size follows the clip's shape, so a new clip asks it again.
    settings: { ...state.settings, size: null },
    attempted: false,
    run: null,
    takes: [],
    selectedTakeId: null,
    compare: { ...state.compare, position: MODES[state.mode].compareStart },
    problem: clipProblem(clip),
    cutsKept: false,
    undo: null,
  };
};

const onClipCleared = (state) => {
  const fresh = initialStudioState();
  return { ...fresh, mode: state.mode, compare: { ...fresh.compare, position: MODES[state.mode].compareStart } };
};

const onModeChanged = (state, { mode }) => {
  if (!MODES[mode] || mode === state.mode) return state;
  const next = { ...state, mode, compare: { ...state.compare, position: MODES[mode].compareStart } };
  return state.trim ? setTrim(next, state.trim) : next;
};

const onPictureSet = (state, { slot, picture }) => {
  const slots = MODES[state.mode].slots;
  if (!Number.isInteger(slot) || slot < 0 || slot >= slots.length || !picture?.path) return state;
  return withModeInputs(state, (current) => {
    const pictures = Array.from({ length: Math.max(current.pictures.length, slot + 1) }, (_, i) => current.pictures[i] ?? null);
    pictures[slot] = { ...picture };
    return { pictures };
  });
};

const onPictureRemoved = (state, { slot }) => {
  const current = state.inputs[state.mode];
  if (!current.pictures[slot]) return state;
  return withModeInputs(state, () => {
    // A hole, not a shift: the Second view stays the Second view.
    const pictures = current.pictures.map((p, i) => (i === slot ? null : p));
    while (pictures.length && pictures[pictures.length - 1] === null) pictures.pop();
    return { pictures };
  });
};

const onSentenceSet = (state, { text }) =>
  withModeInputs(state, () => ({ sentence: typeof text === 'string' ? text.slice(0, SENTENCE_MAX) : '' }));

const onGreenScreenSet = (state, { on }) => {
  if (!MODES[state.mode].greenScreen) return state;
  return withModeInputs(state, () => ({ greenScreen: Boolean(on) }));
};

const onRemoveBackgroundSet = (state, { on }) => {
  if (!MODES[state.mode].removesBackground) return state;
  return withModeInputs(state, () => ({ removeBackground: Boolean(on) }));
};

/** A clip under 4 s never runs; the selectors ask this too. */
export const isTooShortClip = (state) =>
  state.problem?.kind === 'tooShort' || (state.clip != null && state.clip.seconds < SHORTEST_CLIP_SECONDS);

// Seconds into the source clip where a take starts (the run's trim start); 0 when unknown.
const startOf = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

const onRunStarted = (state, { takeId, where, clipStart, passes }) => {
  if (!hasConfirmedClip(state) || !takeId || isTooShortClip(state)) return state;
  return { ...state, screen: 'running', attempted: false, run: { takeId, where, clipStart: startOf(clipStart), ...(Number.isFinite(passes) && passes > 0 ? { passes } : {}) }, problem: null };
};

const isCurrentRun = (state, takeId) => state.screen === 'running' && state.run?.takeId === takeId;

const onRunFinished = (state, { takeId, path }) => {
  if (!isCurrentRun(state, takeId)) return state;
  const take = { id: takeId, path, where: state.run.where, mode: state.mode, kept: false, clipStart: startOf(state.run.clipStart), seconds: runSeconds(state.trim, MODES[state.mode].range) };
  return {
    ...state,
    screen: 'takes',
    run: null,
    takes: [...state.takes, take],
    selectedTakeId: takeId,
    compare: { ...state.compare, position: MODES[state.mode].compareStart },
  };
};

// A run the host lost (stopped or removed outside the studio) is said quietly: no
// part, no message, the inputs stay.
// `where` is where it ran, so Try again goes to the same place.
function failureProblem({ code, message, pass }, where, passes) {
  if (code === 'LOST') return { kind: 'lost', where };
  return { kind: code === 'OOM' ? 'oom' : 'failed', pass, ...(passes ? { passes } : {}), ...(typeof code === 'string' && code ? { code } : {}), message, where };
}

const onRunFailed = (state, event) => {
  if (!isCurrentRun(state, event.takeId)) return state;
  return {
    ...state,
    screen: afterRunScreen(state.takes),
    run: null,
    problem: failureProblem(event, state.run?.where, state.run?.passes),
  };
};

const onRunCancelled = (state, { takeId }) => {
  if (!isCurrentRun(state, takeId)) return state;
  return { ...state, screen: afterRunScreen(state.takes), run: null, problem: null };
};

const onTakeSelected = (state, { id }) => {
  if (!state.takes.some((t) => t.id === id)) return state;
  return { ...state, selectedTakeId: id };
};

const onTakeKeptToggled = (state, { id }) => {
  if (!state.takes.some((t) => t.id === id)) return state;
  return { ...state, takes: state.takes.map((t) => (t.id === id ? { ...t, kept: !t.kept } : t)) };
};

const onTakeDeleted = (state, { id, at }) => {
  const index = state.takes.findIndex((t) => t.id === id);
  if (index < 0) return state;
  const takes = state.takes.filter((t) => t.id !== id);
  const keepSelection = state.selectedTakeId !== id && takes.some((t) => t.id === state.selectedTakeId);
  return {
    ...state,
    screen: takes.length ? state.screen : 'loaded',
    takes,
    selectedTakeId: keepSelection ? state.selectedTakeId : (takes[takes.length - 1]?.id ?? null),
    undo: { take: state.takes[index], index, at },
  };
};

const onUndoDelete = (state) => {
  if (!state.undo) return state;
  const { take, index } = state.undo;
  const takes = [...state.takes];
  takes.splice(Math.min(Math.max(0, index), takes.length), 0, take);
  return {
    ...state,
    screen: state.screen === 'running' ? 'running' : 'takes',
    takes,
    selectedTakeId: take.id,
    undo: null,
  };
};

// A timer from an older delete must not clear a newer undo: when the event
// names its delete time, it only clears that one.
const onUndoExpired = (state, { at }) => {
  if (!state.undo) return state;
  if (at !== undefined && at !== state.undo.at) return state;
  return { ...state, undo: null };
};

const onCompareSet = (state, { position }) => {
  if (!Number.isFinite(position)) return state;
  return { ...state, compare: { ...state.compare, position: Math.min(100, Math.max(0, position)) } };
};

const onCompareViewSet = (state, { view }) => {
  if (!COMPARE_VIEWS.includes(view)) return state;
  return { ...state, compare: { ...state.compare, view } };
};

const onTrimToLongestShot = (state) => {
  if (!state.clip) return state;
  return setTrim(state, longestShot(state.clip.cuts, state.clip.seconds));
};

// "Trim to 10 s" is the way out of an out of memory stop, so it clears that.
// It keeps that much video when the clip has it: near the clip end the start
// moves back rather than the run getting shorter.
const onTrimToSeconds = (state, { seconds }) => {
  if (!state.clip || !state.trim || !Number.isFinite(seconds)) return state;
  const fits = state.trim.start + seconds <= state.clip.seconds;
  const start = fits ? state.trim.start : Math.max(0, state.clip.seconds - seconds);
  const next = setTrim(state, { start, end: start + seconds });
  return state.problem?.kind === 'oom' ? { ...next, problem: null } : next;
};

// Too short has no dismiss: choosing another clip is its only way out.
const onProblemDismissed = (state) => {
  if (!state.problem || state.problem.kind === 'tooShort') return state;
  return { ...state, problem: null };
};

const SCREENS = new Set(['empty', 'consent', 'loaded', 'running', 'takes']);
const isObject = (v) => v != null && typeof v === 'object' && !Array.isArray(v);

// Each mode's saved fields over the empty mode; a field of the wrong type
// takes the empty value, so the selectors never meet a hole.
function restoredInputs(saved) {
  const source = isObject(saved) ? saved : {};
  return Object.fromEntries(MODE_ORDER.map((id) => {
    const empty = emptyInputs();
    const m = isObject(source[id]) ? source[id] : {};
    return [id, {
      pictures: Array.isArray(m.pictures) ? m.pictures.map((p) => (isObject(p) && typeof p.path === 'string' ? p : null)) : empty.pictures,
      sentence: typeof m.sentence === 'string' ? m.sentence.slice(0, SENTENCE_MAX) : empty.sentence,
      greenScreen: typeof m.greenScreen === 'boolean' ? m.greenScreen : empty.greenScreen,
      // A session from before the switch restores with it on, like a new one.
      removeBackground: typeof m.removeBackground === 'boolean' ? m.removeBackground : empty.removeBackground,
    }];
  }));
}

const isTake = (t) => isObject(t) && typeof t.id === 'string' && typeof t.path === 'string';

// A saved session comes from storage and may be anything: refuse what cannot
// be repaired (another version, an unknown mode or screen, takes that are not
// a list, a clip without its trim or the other way round, a run screen with
// no run to end) and repair the rest.
const onSessionRestored = (state, { state: saved }) => {
  if (!isObject(saved) || saved.v !== STATE_VERSION || !MODES[saved.mode]) return state;
  if (!SCREENS.has(saved.screen) || !Array.isArray(saved.takes)) return state;
  if ((saved.clip == null) !== (saved.trim == null)) return state;
  if (saved.screen === 'running' && !(isObject(saved.run) && typeof saved.run.takeId === 'string')) return state;
  const fresh = initialStudioState();
  const takes = saved.takes.filter(isTake).map((t) => ({ ...t, clipStart: startOf(t.clipStart) }));
  const run = isObject(saved.run) ? { ...saved.run, clipStart: startOf(saved.run.clipStart) } : null;
  return {
    ...fresh,
    ...saved,
    inputs: restoredInputs(saved.inputs),
    // Snapping is the person's switch (TrimTimeline); a session from before it existed, or
    // one with no true or false, restores with it on.
    settings: {
      ...fresh.settings,
      ...(isObject(saved.settings) ? saved.settings : {}),
      snap: typeof saved.settings?.snap === 'boolean' ? saved.settings.snap : true,
    },
    compare: { ...fresh.compare, ...(isObject(saved.compare) ? saved.compare : {}) },
    run,
    takes,
    selectedTakeId: takes.some((t) => t.id === saved.selectedTakeId) ? saved.selectedTakeId : (takes[takes.length - 1]?.id ?? null),
    // The cuts banner is derived now; a session saved with the old stored problem drops it.
    problem: saved.problem?.kind === 'cuts' ? null : (saved.problem ?? null),
    cutsKept: saved.cutsKept === true,
    attempted: false,
    undo: null,
  };
};

const HANDLERS = {
  CLIP_LOADED: onClipLoaded,
  CONSENT_CONFIRMED: (state) => (state.screen === 'consent' ? { ...state, screen: 'loaded' } : state),
  CLIP_CLEARED: onClipCleared,
  MODE_CHANGED: onModeChanged,
  PICTURE_SET: onPictureSet,
  PICTURE_REMOVED: onPictureRemoved,
  SENTENCE_SET: onSentenceSet,
  GREEN_SCREEN_SET: onGreenScreenSet,
  REMOVE_BACKGROUND_SET: onRemoveBackgroundSet,
  SETTINGS_TOGGLED: (state) => ({ ...state, settings: { ...state.settings, open: !state.settings.open } }),
  SNAP_TOGGLED: (state) => ({ ...state, settings: { ...state.settings, snap: !state.settings.snap } }),
  // A smaller size is the way out of an out of memory stop, so it clears that.
  SIZE_SET: (state, { size }) => ({
    ...state,
    settings: { ...state.settings, size: size ?? null },
    problem: state.problem?.kind === 'oom' ? null : state.problem,
  }),
  QUALITY_SET: (state, { quality }) => ({ ...state, settings: { ...state.settings, quality: quality ?? null } }),
  TRIM_SET: (state, { trim }) => setTrim(state, trim),
  RUN_ATTEMPTED: (state) => (state.attempted ? state : { ...state, attempted: true }),
  RUN_STARTED: onRunStarted,
  RUN_FINISHED: onRunFinished,
  RUN_FAILED: onRunFailed,
  RUN_CANCELLED: onRunCancelled,
  TAKE_SELECTED: onTakeSelected,
  TAKE_KEPT_TOGGLED: onTakeKeptToggled,
  TAKE_DELETED: onTakeDeleted,
  UNDO_DELETE: onUndoDelete,
  UNDO_EXPIRED: onUndoExpired,
  COMPARE_SET: onCompareSet,
  COMPARE_VIEW_SET: onCompareViewSet,
  TRIM_TO_LONGEST_SHOT: onTrimToLongestShot,
  TRIM_TO_SECONDS: onTrimToSeconds,
  PROBLEM_DISMISSED: onProblemDismissed,
  KEEP_CUTS: (state) => (state.cutsKept ? state : { ...state, cutsKept: true }),
  SESSION_RESTORED: onSessionRestored,
};

export function studioReducer(state, event) {
  const handler = HANDLERS[event?.type];
  if (!handler) return state;
  if (state.screen === 'running' && !ALLOWED_WHILE_RUNNING.has(event.type)) return state;
  return handler(state, event);
}
