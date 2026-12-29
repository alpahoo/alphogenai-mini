// The studio session in the plugin's own storage (a convenience, never the truth).
// SimpliGen's storage answers asynchronously, so the page reads the session before
// the host is made and hands it in as `initial`; `load` then answers at once. A
// save is written at most once per interval, with the latest value.

export const SESSION_KEY = 'session';
export const SAVE_INTERVAL_MS = 500;

/**
 * @param {object} deps
 * @param {object|null} deps.initial    the session SimpliGen held when the page opened
 * @param {{set: (args: {key: string, value: unknown}) => Promise<unknown>}} deps.storage  sg.storage
 * @param {number} [deps.intervalMs]
 * @param {Function} [deps.setTimeout]
 * @param {Function} [deps.clearTimeout]
 */
export function createSession({
  initial,
  storage,
  intervalMs = SAVE_INTERVAL_MS,
  setTimeout: startTimer = globalThis.setTimeout,
  clearTimeout: stopTimer = globalThis.clearTimeout,
}) {
  let latest = initial ?? null;
  let waiting = false;
  let timer = null;

  function write() {
    timer = null;
    if (!waiting) return;
    waiting = false;
    try {
      Promise.resolve(storage.set({ key: SESSION_KEY, value: latest })).catch(() => { /* a convenience only */ });
    } catch { /* a convenience only */ }
  }

  return {
    load: () => latest,
    save(obj) {
      latest = obj;
      waiting = true;
      if (!timer) timer = startTimer(write, intervalMs);
    },
    /** Write a waiting save now (the page is closing). */
    flush() {
      if (timer) stopTimer(timer);
      write();
    },
  };
}
