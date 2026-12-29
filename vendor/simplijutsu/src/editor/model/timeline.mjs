// Pure trim timeline arithmetic: part boundaries, pointer mapping, keyboard nudges, fills.
import { clampTrim } from './clipMath.mjs';

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (v) => Math.round(v * 1e6) / 1e6;

/** Boundaries between parts in clip seconds: the trim split into `passes` equal parts. */
export function passTicks(trim, passes) {
  const n = Math.max(1, Math.floor(passes));
  const step = (trim.end - trim.start) / n;
  const ticks = [];
  for (let i = 1; i < n; i += 1) ticks.push(round6(trim.start + step * i));
  return ticks;
}

/** Pointer x inside a track `width` px wide to clip seconds, clamped to the clip. */
export function positionToSeconds(x, width, clipSeconds) {
  if (!(width > 0)) return 0;
  return round6(clamp(x / width, 0, 1) * clipSeconds);
}

/**
 * Move one handle by `deltaSeconds` (0.1 s arrow, 1 s with Shift, or a drag) through
 * clampTrim. The start handle keeps the end where it is: a move that would make the run
 * shorter than the mode's minimum stops at the minimum (a fast drag lands far past it
 * in one pointer move, and must not leave the handle behind).
 */
export function nudge(trim, handle, deltaSeconds, clipSeconds, range) {
  if (handle === 'start') {
    let start = clamp(trim.start + deltaSeconds, 0, clipSeconds);
    start = Math.max(start, trim.end - range.max);
    start = Math.max(0, Math.min(start, trim.end - Math.min(range.min, clipSeconds)));
    return clampTrim({ start, end: trim.end }, clipSeconds, range);
  }
  return clampTrim({ start: trim.start, end: trim.end + deltaSeconds }, clipSeconds, range);
}

/**
 * Where a dragged handle lands with snapping on. A clip edge or a hard cut within
 * `reach` seconds of the pointer (`seconds`) takes the handle; otherwise the handle
 * lands where the run is a whole number of seconds long (the other handle stays).
 * The result goes through nudge, so the mode's range still holds.
 * @param {{start: number, end: number}} trim
 * @param {'start'|'end'} handle
 * @param {number} seconds  where the pointer is, in clip seconds
 * @param {number} clipSeconds
 * @param {{min: number, max: number}} range
 * @param {{cuts?: number[], reach?: number}} [options]
 */
export function snapDrag(trim, handle, seconds, clipSeconds, range, { cuts = [], reach = 0 } = {}) {
  const points = [0, clipSeconds, ...(Array.isArray(cuts) ? cuts : [])];
  let near = null;
  for (const p of points) {
    const d = Math.abs(p - seconds);
    if (d <= reach && (near === null || d < Math.abs(near - seconds))) near = p;
  }
  let target;
  if (near !== null) target = near;
  else if (handle === 'end') target = trim.start + Math.round(seconds - trim.start);
  else target = trim.end - Math.round(trim.end - seconds);
  const current = handle === 'start' ? trim.start : trim.end;
  return nudge(trim, handle, target - current, clipSeconds, range);
}

/** Per part fill 0..1 from the running part (1 based) and the progress inside it (0..100). */
export function fillFor({ pass, passes, chunkProgress }) {
  const n = Math.max(1, Math.floor(passes || 1));
  const raw = Math.floor(pass || 0);
  const current = raw > n ? n + 1 : Math.max(0, raw);
  const progress = clamp((chunkProgress || 0) / 100, 0, 1);
  return Array.from({ length: n }, (_, i) => {
    const idx = i + 1;
    if (idx < current) return 1;
    if (idx === current) return round6(progress);
    return 0;
  });
}
