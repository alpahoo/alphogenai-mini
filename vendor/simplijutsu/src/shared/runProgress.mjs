// How a run's progress reads, whatever host runs it: whether it is still going, which
// part of a chained run it is on, and the error a cancel that did not take rejects with.

/** The RunState statuses that still change. */
const ACTIVE = new Set(['queued', 'running']);

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** A run that is still in the queue or on the GPU. */
export function isActiveRun(run) {
  return Boolean(run && ACTIVE.has(run.status));
}

/**
 * The part a chained run is on, and how far into it. SimpliGen reports one percent
 * for the whole run, `((i + within / 100) / total) * 100` for part i of total.
 * @param {number} percent  0..100
 * @param {number} passes
 * @returns {{pass: number, chunkProgress: number}}
 */
export function partsOf(percent, passes) {
  const total = Number.isFinite(passes) && passes >= 1 ? Math.round(passes) : 1;
  const done = (clamp(percent, 0, 100) * total) / 100;
  const pass = Math.min(total, Math.floor(done) + 1);
  return { pass, chunkProgress: clamp((done - (pass - 1)) * 100, 0, 100) };
}

/** The error cancelRun rejects with when SimpliGen did not stop the run. */
export function cancelFailed(cause) {
  const err = new Error('The run could not be stopped');
  err.code = 'CANCEL_FAILED';
  if (cause !== undefined) err.cause = cause;
  return err;
}
