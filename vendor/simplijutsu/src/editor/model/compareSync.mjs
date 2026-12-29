// Where the compare view's before side should be. Pure: the view only applies it.

/** Seconds kept before the source's end: a video sent to its very end ends, and play() would restart it from 0. */
export const BEFORE_END_MARGIN = 0.05;

const nonNegative = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/**
 * The before side's time for the take's `afterTime`, with the take starting `offset`
 * seconds into the source. Held just before the source's end when the take runs past it
 * (rounding, or a take a little longer than its span); `atEnd` then says not to restart
 * the before side. An unknown duration does not clamp.
 * @param {number} afterTime       the take's current time
 * @param {number} offset          where the take starts in the source
 * @param {number} beforeDuration  the source's duration (NaN or Infinity while unknown)
 * @returns {{time: number, atEnd: boolean}}
 */
export function beforeTarget(afterTime, offset, beforeDuration) {
  const wanted = nonNegative(afterTime) + nonNegative(offset);
  if (!Number.isFinite(beforeDuration) || !(beforeDuration > 0)) return { time: wanted, atEnd: false };
  const last = Math.max(0, beforeDuration - BEFORE_END_MARGIN);
  return wanted >= last - 1e-6 ? { time: last, atEnd: true } : { time: wanted, atEnd: false };
}
