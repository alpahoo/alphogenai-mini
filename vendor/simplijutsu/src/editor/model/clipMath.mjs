// Pure clip arithmetic for the editor: trims, run length, shots, aspect, labels.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round6 = (v) => Math.round(v * 1e6) / 1e6;

/** Keep the start, cap the length at range.max and the clip, keep at least min(range.min, clip). */
export function clampTrim(trim, clipSeconds, range) {
  const minLen = Math.min(range.min, clipSeconds);
  const start = clamp(trim.start, 0, clipSeconds - minLen);
  let end = Math.min(trim.end, start + range.max, clipSeconds);
  end = Math.max(end, start + minLen);
  return { start: round6(start), end: round6(Math.min(end, clipSeconds)) };
}

export function initialTrim(clipSeconds, range) {
  return { start: 0, end: Math.min(clipSeconds, range.max) };
}

/** Whole seconds the run will produce, within the mode's range. */
export function runSeconds(trim, range) {
  return clamp(Math.floor(trim.end - trim.start + 1e-6), range.min, range.max);
}

/**
 * Seconds of video in one part of a run: the run's seconds shared by its parts, to one
 * decimal (the estimate says "about 6.7 s of video each"). Null without the seconds.
 */
export function partSeconds(seconds, passes) {
  if (!Number.isFinite(seconds) || !(seconds > 0)) return null;
  const parts = Number.isFinite(passes) && passes >= 1 ? Math.round(passes) : 1;
  return Math.round((seconds / parts) * 10) / 10;
}

/** The longest stretch between two cuts (the clip edges count as cuts). */
export function longestShot(cuts, clipSeconds) {
  const points = [0, ...[...cuts].sort((a, b) => a - b), clipSeconds];
  let best = { start: 0, end: clipSeconds };
  let bestLen = -1;
  for (let i = 1; i < points.length; i += 1) {
    const len = points[i] - points[i - 1];
    if (len > bestLen) {
      bestLen = len;
      best = { start: points[i - 1], end: points[i] };
    }
  }
  return best;
}

/** Nearest aspect key by log ratio; '21:9' only counts when the clip is wider than 2:1. */
export function nearestAspect(width, height, keys) {
  const ratio = width / height;
  let best = null;
  let bestDist = Infinity;
  for (const key of keys) {
    if (key === '21:9' && !(ratio > 2)) continue;
    const [w, h] = key.split(':').map(Number);
    if (!(w > 0) || !(h > 0)) continue;
    const dist = Math.abs(Math.log(ratio / (w / h)));
    if (dist < bestDist) {
      bestDist = dist;
      best = key;
    }
  }
  return best;
}

export function formatClock(seconds) {
  const tenths = Math.round(Math.max(0, seconds) * 10);
  const m = Math.floor(tenths / 600);
  const s = (tenths % 600) / 10;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

/** i18n descriptor: time.aboutMinutes { min } under 60, time.aboutHoursMinutes { h, min } from 60. */
export function formatMinutes(min) {
  const total = Math.max(1, Math.round(min));
  if (total < 60) return { key: 'time.aboutMinutes', params: { min: total } };
  return { key: 'time.aboutHoursMinutes', params: { h: Math.floor(total / 60), min: total % 60 } };
}

/** Shorten a file name in the middle, keeping the extension. */
export function middleTruncate(name, max = 18) {
  if (name.length <= max) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot) : '';
  const head = Math.max(1, max - ext.length - 2);
  return `${name.slice(0, head)}…${ext}`;
}

/** "0:00.0 / 0:24.0" for the player's controls bar. An unknown time or length reads as zero. */
export function formatPlayerTime(current, duration) {
  const safe = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
  return `${formatClock(safe(current))} / ${formatClock(safe(duration))}`;
}
