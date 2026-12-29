import type { RunState } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import type { RenderRequest } from "@/lib/simplijutsu/config";

/** What renders and keeps the files, behind the page. */
export interface StudioEngine {
  /** True: nothing is rendered nor spent, and files live as long as the page. */
  simulated: boolean;
  addFile(file: File): Promise<string>;
  mediaUrl(path: string): string;
  downloadUrl(path: string): string;
  start(request: RenderRequest): Promise<string>;
  /** The same object until the run changes; null when the engine does not know the run. */
  getRun(runId: string): RunState | null;
  /** Follows a run started before this page was opened. */
  watch(runId: string): void;
  subscribe(listener: () => void): () => void;
  /** Rejects when the run could not be stopped. */
  cancel(runId: string): Promise<void>;
  remove(runId: string): Promise<void>;
  /** Where the page was, for the next visit. */
  session: { load(): object | null; save(state: object): void };
  dispose(): void;
}

export const runState = (patch: Partial<RunState> & Pick<RunState, "status">): RunState => ({
  where: "local", pass: 1, passes: 1, chunkProgress: 0, elapsedMs: 0, phaseLabel: "", resultPath: null, error: null, cancellable: false, ...patch,
});

/** Tells subscribers something changed (`useSyncExternalStore`). */
export function createListeners() {
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    notify: () => { for (const listener of [...listeners]) listener(); },
  };
}
