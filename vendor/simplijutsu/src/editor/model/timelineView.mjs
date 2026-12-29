// Pure arithmetic for the clip timeline: the visible window of the clip (the view),
// zoom and pan, the ruler's ticks, which frame each picture slot shows, sliding the
// selection and setting its length. Times are clip seconds; a view is { from, to }.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (v) => Math.round(v * 1e6) / 1e6;

/** A clip up to this long opens whole; a longer one opens on this much of it. */
export const OPEN_VIEW_SECONDS = 120;
/** The narrowest the view zooms to. */
export const MIN_VIEW_SECONDS = 2;
/** Ruler labels never sit closer than this. */
export const MIN_LABEL_PX = 70;

function placed(center, span, clipSeconds) {
  const s = Math.min(span, clipSeconds);
  const from = clamp(center - s / 2, 0, clipSeconds - s);
  return { from: round6(from), to: round6(from + s) };
}

/** The view a clip opens on: whole, or two minutes around the selection. */
export function initialView(clipSeconds, trim) {
  if (clipSeconds <= OPEN_VIEW_SECONDS) return { from: 0, to: clipSeconds };
  const center = trim ? (trim.start + trim.end) / 2 : 0;
  return placed(center, OPEN_VIEW_SECONDS, clipSeconds);
}

/**
 * The view `factor` times as wide (below 1 zooms in), the time `anchor` staying
 * at the same place on screen. Between MIN_VIEW_SECONDS and the whole clip.
 */
export function zoomView(view, factor, anchor, clipSeconds) {
  const span = view.to - view.from;
  const next = clamp(span * factor, Math.min(MIN_VIEW_SECONDS, clipSeconds), clipSeconds);
  const share = span > 0 ? (anchor - view.from) / span : 0.5;
  const from = clamp(anchor - share * next, 0, clipSeconds - next);
  return { from: round6(from), to: round6(from + next) };
}

/** The view moved `deltaSeconds` along the clip, never past either end. */
export function panView(view, deltaSeconds, clipSeconds) {
  const span = view.to - view.from;
  const from = clamp(view.from + deltaSeconds, 0, clipSeconds - span);
  return { from: round6(from), to: round6(from + span) };
}

/**
 * The view showing the selection: unchanged when it already does, else centred on
 * it, widened to the selection and a margin when the selection is wider.
 */
export function revealTrim(view, trim, clipSeconds) {
  if (!trim) return view;
  if (trim.start >= view.from - 1e-9 && trim.end <= view.to + 1e-9) return view;
  const len = trim.end - trim.start;
  const span = view.to - view.from;
  return placed((trim.start + trim.end) / 2, len <= span ? span : len * 1.2, clipSeconds);
}

/** Pixels from the left of a `width` px track for time `t`. */
export function toX(t, view, width) {
  const span = view.to - view.from;
  return span > 0 ? ((t - view.from) / span) * width : 0;
}

/** Time at `x` px on a `width` px track, inside the view. */
export function toTime(x, view, width) {
  if (!(width > 0)) return view.from;
  return round6(view.from + clamp(x / width, 0, 1) * (view.to - view.from));
}

// Round label steps and the finer ticks between them.
const STEPS = [
  [0.1, 0.05], [0.2, 0.1], [0.5, 0.1], [1, 0.2], [2, 0.5], [5, 1], [10, 2], [15, 5],
  [30, 5], [60, 10], [120, 30], [300, 60], [600, 120], [1800, 300], [3600, 600],
];

/** A ruler label: minutes and seconds, with tenths when the step is under a second. */
export function formatRuler(t, step) {
  const tenths = Math.round(Math.max(0, t) * 10);
  const m = Math.floor(tenths / 600);
  const s = (tenths % 600) / 10;
  const secs = step < 1 ? s.toFixed(1) : String(Math.floor(s));
  return `${m}:${s < 10 ? '0' : ''}${secs}`;
}

/**
 * The ruler for a view on a `width` px track: the round label step that keeps labels
 * MIN_LABEL_PX apart, its labelled ticks and the finer unlabelled ones.
 * @returns {{step: number, major: Array<{t: number, label: string}>, minor: number[]}}
 */
export function rulerTicks(view, width) {
  const span = view.to - view.from;
  if (!(span > 0) || !(width > 0)) return { step: 1, major: [], minor: [] };
  const pxPerSecond = width / span;
  const [step, fine] = STEPS.find(([s]) => s * pxPerSecond >= MIN_LABEL_PX) ?? STEPS[STEPS.length - 1];
  const major = [];
  const minor = [];
  const first = Math.ceil(round6(view.from / fine)) * fine;
  for (let t = first; t <= view.to + 1e-9; t = round6(t + fine)) {
    const onStep = Math.abs(t / step - Math.round(t / step)) < 1e-6;
    if (onStep) major.push({ t: round6(t), label: formatRuler(t, step) });
    else minor.push(round6(t));
  }
  return { step, major, minor };
}

/**
 * The trim panel's ruler: five evenly spaced times across the view, its ends included.
 * `share` is the place along the track, 0 to 1.
 * @returns {Array<{t: number, label: string, share: number}>}
 */
export function rulerFive(view) {
  const span = view.to - view.from;
  if (!(span > 0)) return [];
  return [0, 1, 2, 3, 4].map((i) => {
    const t = round6(view.from + (span * i) / 4);
    return { t, label: formatRuler(t, 1), share: i / 4 };
  });
}

/**
 * The "Part N" tags inside the selection: one per part wide enough to hold its tag,
 * `left` in px from the selection's left edge. `bounds` is the selection's start,
 * each part line and its end (seconds).
 * @returns {Array<{part: number, left: number}>}
 */
export function partTags(bounds, view, width, minPx) {
  const tags = [];
  for (let i = 0; i < bounds.length - 1; i += 1) {
    const from = toX(bounds[i], view, width);
    const to = toX(bounds[i + 1], view, width);
    if (to - from >= minPx) tags.push({ part: i + 1, left: round6(from - toX(bounds[0], view, width)) });
  }
  return tags;
}

/**
 * The picture slots across a `width` px track `height` px high: each a tile of the
 * strip at its own shape, showing the frame of the time under its middle.
 * @param {{count: number, tileWidth: number, tileHeight: number}|null} strip
 * @returns {Array<{x: number, index: number}>}
 */
export function frameSlots(view, width, strip, clipSeconds, height) {
  if (!strip || !(strip.count > 0) || !(strip.tileHeight > 0) || !(width > 0) || !(clipSeconds > 0)) return [];
  const slotWidth = strip.tileWidth * (height / strip.tileHeight);
  if (!(slotWidth > 0)) return [];
  const slots = [];
  const n = Math.ceil(width / slotWidth - 1e-9);
  for (let k = 0; k < n; k += 1) {
    const x = round6(k * slotWidth);
    const t = toTime(x + slotWidth / 2, view, width);
    slots.push({ x, index: clamp(Math.floor((t / clipSeconds) * strip.count), 0, strip.count - 1) });
  }
  return slots;
}

/**
 * The selection moved `deltaSeconds`, its length kept, inside the clip. With snap,
 * an edge within `reach` of a cut or a clip end lands on it.
 */
export function slideTrim(trim, deltaSeconds, clipSeconds, { snap = false, cuts = [], reach = 0 } = {}) {
  const len = trim.end - trim.start;
  let start = clamp(trim.start + deltaSeconds, 0, clipSeconds - len);
  if (snap) {
    const points = [0, clipSeconds, ...(Array.isArray(cuts) ? cuts : [])];
    let best = null;
    for (const p of points) {
      for (const candidate of [p, p - len]) {
        const edge = candidate === p ? start : start + len;
        const d = Math.abs(p - edge);
        if (d <= reach && candidate >= -1e-9 && candidate + len <= clipSeconds + 1e-9 && (best === null || d < best.d)) best = { start: candidate, d };
      }
    }
    if (best) start = best.start;
  }
  return { start: round6(start), end: round6(start + len) };
}

/**
 * The selection `seconds` long (inside the mode's range and the clip), keeping its
 * start, or ending at the clip's end when it would run past it.
 */
export function setLength(trim, seconds, clipSeconds, range) {
  const len = clamp(seconds, Math.min(range.min, clipSeconds), Math.min(range.max, clipSeconds));
  const start = Math.min(trim.start, clipSeconds - len);
  return { start: round6(Math.max(0, start)), end: round6(Math.max(0, start) + len) };
}
