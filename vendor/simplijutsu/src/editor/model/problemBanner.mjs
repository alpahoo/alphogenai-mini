import { detailsOf } from './hostErrors.mjs';

// Which banner a stage problem shows and which actions it offers: a plan of copy
// keys and action ids, with no React. ProblemBanner maps the ids to handlers.

/** Seconds the memory way out trims to when nothing smaller or cloud is on offer. */
export const OOM_TRIM_SECONDS = 10;

const sizeNumber = (label) => {
  const m = /\d+/.exec(String(label ?? ''));
  return m ? Number(m[0]) : null;
};

/**
 * The recipe's smallest numbered size (480p beats 720p), or null when the chosen
 * size already is the smallest or no size label carries a number.
 * @param {Array<{index: number, label: string}>|null|undefined} sizes
 * @param {number} chosenIndex
 */
export function smallestSize(sizes, chosenIndex) {
  if (!Array.isArray(sizes)) return null;
  const numbered = sizes.map((s) => ({ s, n: sizeNumber(s.label) })).filter((x) => x.n != null);
  if (numbered.length === 0) return null;
  const smallest = numbered.reduce((a, b) => (b.n < a.n ? b : a));
  const chosen = numbered.find((x) => x.s.index === chosenIndex);
  if (chosen && chosen.n <= smallest.n) return null;
  return smallest.s;
}

// The English of every key this plan names, carried here so a missing translation
// still reads (the locale file holds the same text).
const EN = Object.freeze({
  cutsOne: "1 hard cut in the selection",
  cutsMany: "{{count}} hard cuts in the selection",
  cutsBody: "SimpliJutsu works best on one continuous shot.",
  trimLongest: "Trim to the longest shot",
  keepCuts: "Keep the cuts",
  shortTitle: "This clip is {{seconds}} s long",
  shortBody: "Clips need at least 4 s. Choose a longer clip of the same shot.",
  otherClip: "Choose another clip",
  useSize: "Use {{size}}",
  trimTen: "Trim to {{seconds}} s",
  runCloud: "Run in the cloud",
  oomTitle: "Not enough video memory for this size",
  oomBodyCloud: "Try a shorter selection or a smaller size, or run it in the cloud.",
  oomBody: "Try a shorter selection or a smaller size.",
  lostTitle: "The last run was lost",
  lostBody: "SimpliJutsu lost track of this run. If it is still going, its result will appear in your Gallery. Your inputs are still here.",
  failedTitle: "The run stopped at part {{part}} of {{parts}}",
  failedTitlePart: "The run stopped at part {{part}}",
  failedTitleNoPart: "The run stopped",
  failedBody: "Try again, or check the Downloads and the engine.",
  tryAgain: "Try again",
});

// A copy descriptor: the key, its variables and the English fallback.
const d = (name, vars) => (vars ? { key: `banner.${name}`, vars, fallback: EN[name] } : { key: `banner.${name}`, fallback: EN[name] });

const act = (id, descriptor, primary = false) => ({ id, key: descriptor.key, vars: descriptor.vars, fallback: descriptor.fallback, primary });

/**
 * @param {{ problem: object|null, clip?: {seconds?: number},
 *   smaller?: {label: string}|null, cloud?: boolean }} input
 *   `cloud` is true only when Cloud runs this recipe and the host has a cloud slot.
 * @returns {null|{ tone: 'warning'|'error', title: {key: string, vars?: object},
 *   body: {key: string, vars?: object}|null,
 *   actions: Array<{id: string, key: string, primary: boolean, vars?: object}>,
 *   dismissible: boolean, details?: {code: string, message: string}|null }}
 */
export function bannerPlan({ problem, clip, smaller = null, cloud = false }) {
  if (!problem) return null;

  if (problem.kind === 'cuts') {
    const count = problem.count ?? 0;
    return {
      tone: 'warning',
      title: count === 1 ? d('cutsOne', { count }) : d('cutsMany', { count }),
      body: d('cutsBody'),
      actions: [act('trimLongest', d('trimLongest'), true), act('keepCuts', d('keepCuts'))],
      dismissible: false,
    };
  }

  if (problem.kind === 'tooShort') {
    return {
      tone: 'warning',
      title: d('shortTitle', { seconds: Math.round((clip?.seconds ?? 0) * 10) / 10 }),
      body: d('shortBody'),
      actions: [act('otherClip', d('otherClip'), true)],
      dismissible: false,
    };
  }

  if (problem.kind === 'oom') {
    const actions = [];
    if (smaller) actions.push(act('useSize', d('useSize', { size: smaller.label }), true));
    if (!smaller && !cloud) actions.push(act('trimTen', d('trimTen', { seconds: OOM_TRIM_SECONDS }), true));
    if (cloud) actions.push(act('runCloud', d('runCloud'), actions.length === 0));
    return {
      tone: 'error',
      title: d('oomTitle'),
      body: cloud ? d('oomBodyCloud') : d('oomBody'),
      actions,
      dismissible: true,
    };
  }

  // A lost run may still be going (the host could not follow it), so the banner points
  // at the Gallery and offers no second run: that could take the GPU twice.
  if (problem.kind === 'lost') {
    return {
      tone: 'warning',
      title: d('lostTitle'),
      body: d('lostBody'),
      actions: [],
      dismissible: true,
    };
  }

  // Any other failure: say where it stopped, never the host's developer message.
  const part = Number.isFinite(problem.pass) && problem.pass > 0 ? problem.pass : 0;
  let title = d('failedTitleNoPart');
  // The run's own part count, stored when it started: editing the trim afterwards must not change it.
  const passes = Number.isFinite(problem.passes) ? problem.passes : 0;
  if (part && passes >= part) title = d('failedTitle', { part, parts: passes });
  else if (part) title = d('failedTitlePart', { part });
  return {
    tone: 'error',
    title,
    body: d('failedBody'),
    actions: [act('tryAgain', d('tryAgain'), true)],
    dismissible: true,
    details: detailsOf(problem),
  };
}
