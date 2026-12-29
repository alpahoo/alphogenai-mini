// The running card's progress bar: one segment per part. Pure, so the card only draws it.

/**
 * Fill percent (0..100) of each part's segment for a RunState.
 * Earlier parts are full, the current part shows its own progress, later parts are empty.
 * @param {{status:string, pass:number, passes:number, chunkProgress?:number}} run
 * @returns {number[]}
 */
export function segmentFills(run) {
  const count = Math.max(1, Math.floor(run.passes) || 1);
  const full = run.status === 'done' || (run.status === 'running' && count > 1 && run.pass >= count && (run.chunkProgress ?? 0) >= 100);
  if (full) return Array(count).fill(100);
  if (run.status === 'queued' || run.status === 'lost') return Array(count).fill(0);
  const own = Math.min(100, Math.max(0, run.chunkProgress ?? 0));
  return Array.from({ length: count }, (_, i) => {
    if (i < run.pass - 1) return 100;
    return i === run.pass - 1 ? own : 0;
  });
}

/** The run's overall progress, 0..100: the mean of the segments (what the bar's value says). */
export function overallPercent(run) {
  const fills = segmentFills(run);
  return Math.round(fills.reduce((a, b) => a + b, 0) / fills.length);
}
