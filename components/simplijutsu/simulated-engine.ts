import type { RunState } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import { partsOf } from "@/vendor/simplijutsu/src/shared/runProgress.mjs";
import { createListeners, runState, type StudioEngine } from "./engine";

const STEP_MS = 400;

/** Plays a whole run without any render: the "result" is the clip itself, unchanged. */
export function createSimulatedEngine({ runMs = 10_000 } = {}): StudioEngine {
  const files = new Map<string, string>();
  const runs = new Map<string, RunState>();
  const timers = new Map<string, ReturnType<typeof setInterval>>();
  const { subscribe, notify } = createListeners();
  const put = (id: string, state: RunState) => { runs.set(id, state); notify(); };
  const stop = (id: string) => { clearInterval(timers.get(id)); timers.delete(id); };

  return {
    simulated: true,
    subscribe,
    async addFile(file) {
      const path = `memory/${crypto.randomUUID()}/${file.name}`;
      files.set(path, URL.createObjectURL(file));
      return path;
    },
    mediaUrl: path => files.get(path) ?? "",
    downloadUrl: path => files.get(path) ?? "",
    watch() {},
    // Simulated files die with the page, so there is no visit to come back to.
    session: { load: () => null, save() {} },
    async start(request) {
      const id = crypto.randomUUID();
      const startedAt = Date.now();
      put(id, runState({ status: "queued", passes: request.parts, cancellable: true }));
      timers.set(id, setInterval(() => {
        const elapsedMs = Date.now() - startedAt;
        const done = elapsedMs >= runMs;
        if (done) stop(id);
        put(id, done
          ? runState({ status: "done", pass: request.parts, passes: request.parts, chunkProgress: 100, elapsedMs, resultPath: request.clip.path })
          : runState({ status: "running", ...partsOf(elapsedMs / runMs * 100, request.parts), passes: request.parts, elapsedMs, cancellable: true }));
      }, STEP_MS));
      return id;
    },
    getRun: id => runs.get(id) ?? null,
    async cancel(id) {
      if (!timers.has(id)) return;
      stop(id);
      put(id, runState({ status: "cancelled" }));
    },
    async remove(id) { stop(id); runs.delete(id); },
    dispose() {
      for (const id of [...timers.keys()]) stop(id);
      for (const url of files.values()) URL.revokeObjectURL(url);
      files.clear();
    },
  };
}
