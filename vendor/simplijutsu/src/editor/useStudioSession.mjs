// The studio's session: the reducer started from the host's saved session,
// saved again after each change, and moved on by the host's run state. The
// rules are the pure functions at the top (tested with node --test); the hooks
// below only wire them to React and the host.

import React from 'react';
import { initialStudioState, studioReducer } from './model/studioReducer.mjs';
import { sessionToSave } from './model/selectors.mjs';

/**
 * The reducer event a run's state ends the run with, or null while it goes on.
 * `lost` (the host cannot find the run: stopped or removed outside the studio)
 * ends it like a failure with the code LOST, so a restored session never waits on
 * a run that is gone and the screen says what happened. A done run without a
 * file fails: a take always has a file.
 * @param {{takeId?: string}|null} run   the state's `run`
 * @param {import('./hostContract.mjs').RunState|null} runState
 */
export function eventForRun(run, runState) {
  const takeId = run?.takeId;
  if (!takeId || !runState) return null;
  switch (runState.status) {
    case 'done':
      if (typeof runState.resultPath === 'string' && runState.resultPath) {
        return { type: 'RUN_FINISHED', takeId, path: runState.resultPath };
      }
      return { type: 'RUN_FAILED', takeId, code: 'NO_RESULT', message: '', pass: runState.pass };
    case 'failed':
      return {
        type: 'RUN_FAILED',
        takeId,
        code: runState.error?.code || 'FAILED',
        message: runState.error?.message || '',
        pass: runState.pass,
      };
    case 'lost':
      return { type: 'RUN_FAILED', takeId, code: 'LOST', message: '', pass: runState.pass };
    case 'cancelled':
      return { type: 'RUN_CANCELLED', takeId };
    default:
      return null;
  }
}

/** Milliseconds left: the estimate less what already ran; undefined without either. */
export function leftMsFor(estimate, runState) {
  const minutes = estimate?.minutes;
  if (!Number.isFinite(minutes) || !runState) return undefined;
  return Math.max(0, minutes * 60000 - (Number(runState.elapsedMs) || 0));
}

/**
 * One undo at a time: deleting a take while another waits for its undo commits
 * the waiting one at once.
 * @param {{take: {id: string}}|null} undo  the state's pending undo
 * @param {string} nextId                   the take being deleted now
 */
export function undoPlan(undo, nextId) {
  const pending = undo?.take?.id ?? null;
  return { commitNow: pending && pending !== nextId ? pending : null };
}

/**
 * A new or cleared clip ends the undo window (the reducer drops `undo`), so a delete
 * still waiting for its undo is committed first, or its generation would stay forever.
 * A take already committed (`lastCommitted`) is not committed twice.
 * @param {{take: {id: string}}|null} undo
 * @param {string|null} [lastCommitted]
 */
export function clipChangePlan(undo, lastCommitted = null) {
  const id = undo?.take?.id ?? null;
  return { commitNow: id && id !== lastCommitted ? id : null };
}

/**
 * What the polite live region says when the run state moves: a part done, the
 * take ready, the run failed. An i18n descriptor `{ key, fallback, vars? }` or null.
 */
export function announcementFor(prev, next) {
  if (!next) return null;
  if (next.status === 'done' && prev?.status !== 'done') return { key: 'live.takeReady', fallback: 'Your take is ready' };
  if (next.status === 'failed' && prev?.status !== 'failed') {
    if (!(Number.isFinite(next.pass) && next.pass > 0)) return { key: 'live.runFailedNoPart', fallback: 'The run stopped' };
    return { key: 'live.runFailed', fallback: 'The run stopped at part {{part}}', vars: { part: next.pass } };
  }
  if (prev && next.status === 'running' && next.passes > 1 && prev.pass >= 1 && next.pass > prev.pass) {
    return { key: 'live.partDone', fallback: 'Part {{part}} of {{parts}} done', vars: { part: prev.pass, parts: next.passes } };
  }
  return null;
}

/**
 * The clip a host handed over (Send to, `host.useIncomingClip`) that should load now, or
 * null. It loads once per hand-over (`n`), never over a run: while one goes it waits,
 * and only the newest hand-over loads when the run ends.
 * @param {{n: number, handle: string}|null} incoming
 * @param {number} loadedN  the last hand-over already loaded
 * @param {boolean} busy    a run is going or starting
 */
export function incomingClipToLoad(incoming, loadedN, busy) {
  if (!incoming || typeof incoming.handle !== 'string' || !incoming.handle) return null;
  if (incoming.n === loadedN || busy) return null;
  return incoming.handle;
}

const noIncomingClip = () => null;

/**
 * Loads each clip the host hands over through `loadClip` (the picked clip's path), when
 * no run is going. A host without `useIncomingClip` hands nothing over.
 * @param {import('./hostContract.mjs').Host} host
 * @param {(handle: string) => void} loadClip
 * @param {boolean} busy
 */
export function useIncomingClip(host, loadClip, busy) {
  const useHandOver = typeof host.useIncomingClip === 'function' ? host.useIncomingClip : noIncomingClip;
  const incoming = useHandOver();
  const loaded = React.useRef(0);
  React.useEffect(() => {
    const handle = incomingClipToLoad(incoming, loaded.current, busy);
    if (!handle) return;
    loaded.current = incoming.n;
    loadClip(handle);
  }, [incoming, busy, loadClip]);
}

function restoredState(host) {
  let saved = null;
  try { saved = host.session.load(); } catch { saved = null; }
  return studioReducer(initialStudioState(), { type: 'SESSION_RESTORED', state: saved });
}

/**
 * `[state, dispatch, runState]`: the studio state from the host's session, saved
 * after each change; while a run goes, `runState` is the host's view of it and
 * its end is dispatched (RUN_FINISHED, RUN_FAILED or RUN_CANCELLED), for a run
 * started here and for one a restored session left running.
 * @param {import('./hostContract.mjs').Host} host
 */
export function useStudioSession(host) {
  const [state, dispatch] = React.useReducer(studioReducer, host, restoredState);
  const takeId = state.screen === 'running' ? state.run?.takeId ?? null : null;
  const runState = host.useRun(takeId);

  React.useEffect(() => {
    const event = eventForRun(state.run, runState);
    if (event) dispatch(event);
  }, [state.run, runState]);

  React.useEffect(() => {
    try { host.session.save(sessionToSave(state)); } catch { /* the session is a convenience */ }
  }, [host, state]);

  return [state, dispatch, runState];
}

/**
 * Deleting takes with a 6 s undo. `remove(id)` deletes at once in the state and
 * commits a take still waiting for its undo; `expire()` (the undo toast's timer)
 * ends the window and deletes the generation; `undo()` puts the take back;
 * `commitPending()` deletes a waiting take now (before the clip changes).
 * Leaving the studio commits a delete that is still waiting.
 */
export function useTakeDeletion(host, state, dispatch) {
  const undoRef = React.useRef(state.undo);
  undoRef.current = state.undo;
  // The host object changes with the language; the unmount commit must not follow it.
  const hostRef = React.useRef(host);
  hostRef.current = host;
  const running = state.screen === 'running';

  // The last take handed to the host, so no path deletes the same take twice.
  const committedRef = React.useRef(null);

  const commit = React.useCallback((id) => {
    if (!id || committedRef.current === id) return;
    committedRef.current = id;
    Promise.resolve()
      .then(() => hostRef.current.deleteTake(id))
      .catch((err) => console.error('[simplijutsu] deleting a take failed', err));
  }, []);

  const remove = React.useCallback((id) => {
    if (running) return;
    const { commitNow } = undoPlan(undoRef.current, id);
    if (commitNow) commit(commitNow);
    dispatch({ type: 'TAKE_DELETED', id, at: Date.now() });
  }, [running, commit, dispatch]);

  const expire = React.useCallback(() => {
    const pending = undoRef.current;
    if (!pending) return;
    dispatch({ type: 'UNDO_EXPIRED', at: pending.at });
    commit(pending.take.id);
  }, [commit, dispatch]);

  const undo = React.useCallback(() => dispatch({ type: 'UNDO_DELETE' }), [dispatch]);

  const commitPending = React.useCallback(() => {
    const { commitNow } = clipChangePlan(undoRef.current, committedRef.current);
    if (commitNow) commit(commitNow);
  }, [commit]);

  React.useEffect(() => () => {
    const pending = undoRef.current;
    if (pending) commit(pending.take.id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return { remove, expire, undo, commitPending };
}
