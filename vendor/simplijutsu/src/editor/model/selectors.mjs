// Derived reads of the studio state. Pure; the views ask these and never
// re-derive a rule themselves.

import { MODES } from './modes.mjs';
import { runSeconds } from './clipMath.mjs';
import { isTooShortClip as isTooShort } from './studioReducer.mjs';

const modeInputs = (state) => state.inputs[state.mode];

// "the person", "A person.", " people " all read as the bare word.
const LEADING_ARTICLE = /^(?:the|a|an|all|every)\s+/;
const bareWords = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim().replace(LEADING_ARTICLE, '');

/** Why the sentence is not usable yet: 'empty', 'vague' (names nobody), or null. */
export function sentenceProblem(state) {
  const { sentence } = modeInputs(state);
  if (!sentence.trim()) return 'empty';
  return MODES[state.mode].vagueSentences.includes(bareWords(sentence)) ? 'vague' : null;
}

/** What the current mode still needs, in the order the panel shows it. */
export function missingInputs(state) {
  const { slots } = MODES[state.mode];
  const { pictures } = modeInputs(state);
  const missing = [];
  if (slots.some((slot, i) => slot.required && !pictures[i])) missing.push('picture');
  if (sentenceProblem(state)) missing.push('sentence');
  return missing;
}

/**
 * The two input steps of the panel: 'todo' | 'next' | 'done' | 'attention'.
 * Step 1 is done when every required picture is in. Step 2 is done when the sentence is usable (a vague
 * Swap a Person sentence is not). No clip yet: both 'todo'.
 */
export function stepStates(state) {
  if (!state.clip) return { pictures: 'todo', sentence: 'todo' };
  const missing = missingInputs(state);
  const picturesDone = !missing.includes('picture');
  const sentenceDone = !missing.includes('sentence');
  const pending = (next) => (state.attempted ? 'attention' : next);
  return {
    pictures: picturesDone ? 'done' : pending('next'),
    sentence: sentenceDone ? 'done' : pending(picturesDone ? 'next' : 'todo'),
  };
}

export function canRun(state) {
  if (state.screen !== 'loaded' && state.screen !== 'takes') return false;
  if (!state.clip || isTooShort(state)) return false;
  return missingInputs(state).length === 0;
}

/**
 * The copy key of the amber message each step shows once a run was tried, or null
 * when that step is not missing anything. The one place that picks the message
 * (a vague Swap a Person sentence has its own).
 */
export function attentionKeys(state) {
  const missing = missingInputs(state);
  return {
    picture: missing.includes('picture') ? MODES[state.mode].missingPictureKey : null,
    sentence: missing.includes('sentence')
      ? (sentenceProblem(state) === 'vague' ? 'reason.describeWho' : MODES[state.mode].missingSentenceKey)
      : null,
  };
}

function reasonKey(state) {
  if (!state.clip) return 'reason.addClip';
  if (state.screen === 'consent') return 'reason.consent';
  if (isTooShort(state)) return 'reason.tooShort';
  const [first] = missingInputs(state);
  const keys = attentionKeys(state);
  if (first === 'picture') return keys.picture;
  if (first === 'sentence') return keys.sentence;
  if (state.screen === 'running') return 'reason.running';
  return null;
}

/** The line under the run buttons: quiet until a run was tried, then amber. */
export function reasonLine(state) {
  if (canRun(state)) return null;
  const key = reasonKey(state);
  return key ? { tone: state.attempted ? 'warn' : 'quiet', key } : null;
}

/**
 * Why the mode cannot run yet because of its recipe, as a reason key, or null: no
 * recipe yet (the host is still loading them, or has none for the mode), or the host
 * still checking whether the mode's models are on this PC.
 * @param {{checking?: boolean}|null} recipe
 * @param {string} [status] the host's recipes status
 * @returns {'reason.noRecipe'|'reason.loadingRecipes'|'reason.checkingModels'|null}
 */
export function recipeWait(recipe, status) {
  if (!recipe) return status === 'error' || status === 'missing' ? 'reason.noRecipe' : 'reason.loadingRecipes';
  return recipe.checking === true ? 'reason.checkingModels' : null;
}

/** How many of the clip's cuts fall inside the trim selection: what the clip bar and the cuts banner both say. */
export function cutsInSelection(state) {
  const { clip, trim } = state;
  if (!clip || !trim) return 0;
  return (clip.cuts ?? []).filter((c) => c > trim.start && c < trim.end).length;
}

/**
 * The problem the stage's one banner shows: the state's own (a stopped run, too short),
 * else the hard cut banner while the selection holds a cut on the loaded screen and
 * Keep the cuts has not been chosen. Derived, so it follows the trim.
 */
export function stageProblem(state) {
  if (state.problem) return state.problem;
  const count = cutsInSelection(state);
  if (state.screen === 'loaded' && count > 0 && !state.cutsKept) return { kind: 'cuts', count };
  return null;
}

/** The size index a run would use now: the chosen one if the recipe offers it, else its default. */
export function sizeFor(state, recipe) {
  const chosen = state.settings.size;
  const offered = Array.isArray(recipe.sizes) && recipe.sizes.some((s) => s.index === chosen);
  return chosen != null && offered ? chosen : recipe.defaultSize;
}

function qualityFor(state, recipe) {
  if (!Array.isArray(recipe.qualities) || recipe.qualities.length === 0) return null;
  const chosen = state.settings.quality;
  if (chosen != null && recipe.qualities.some((q) => q.id === chosen)) return chosen;
  return recipe.qualities.find((q) => q.default)?.id ?? null;
}

/** The host's run request (Task 5's RunInput) for the current mode and its recipe. */
export function runInputFor(state, recipe) {
  const mode = MODES[state.mode];
  const { pictures, sentence, greenScreen, removeBackground } = modeInputs(state);
  const { clip, trim } = state;
  return {
    mode: state.mode,
    recipeId: recipe.id,
    clip: {
      path: clip.path,
      start: trim.start,
      seconds: runSeconds(trim, mode.range),
      width: clip.width,
      height: clip.height,
      hasAudio: clip.hasAudio,
    },
    pictures: pictures
      .filter(Boolean)
      .map((p) => (p.characterId ? { path: p.path, characterId: p.characterId } : { path: p.path })),
    sentence: sentence.trim(),
    switches: mode.greenScreen ? { greenScreen: Boolean(greenScreen) } : {},
    // For the host, never in `switches`: those go to the preset, this cuts the pictures out first.
    removeBackground: Boolean(mode.removesBackground && removeBackground),
    size: sizeFor(state, recipe),
    quality: qualityFor(state, recipe),
    seed: null,
  };
}

/** What the host keeps between visits: everything but the undo window and the amber flag. */
export function sessionToSave(state) {
  const { undo: _undo, attempted: _attempted, ...rest } = state;
  return rest;
}

/**
 * Whether a way out may send the person to Cloud: the recipe offers Cloud for its
 * preset (the host's answer) and the host has a cloud run button at all.
 * @param {{cloud?: boolean}|null} recipe
 * @param {boolean} hasCloudSlot
 */
export function offersCloud(recipe, hasCloudSlot) {
  return Boolean(hasCloudSlot && recipe?.cloud === true);
}

/**
 * What "New variation" does for a take. A cloud take goes to the cloud
 * button, where the price is seen; a take made here (or a cloud take with no cloud
 * way) starts at once when the local models are ready, else goes to the local
 * button, which carries the install.
 * @param {{where: 'local'|'cloud'}} take
 * @param {{ready?: boolean, cloud?: boolean}|null} recipe
 * @param {boolean} hasCloudSlot
 * @returns {{start: boolean, where: 'local'|'cloud'}}
 */
export function runAgainPlan(take, recipe, hasCloudSlot) {
  if (take?.where === 'cloud' && offersCloud(recipe, hasCloudSlot)) return { start: false, where: 'cloud' };
  return { start: recipe?.ready === true, where: 'local' };
}
