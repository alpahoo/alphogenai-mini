import type { RunState } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import { createClient } from "@/lib/supabase/client";
import { failureText, SWITCHED_OFF, type RunView } from "@/lib/simplijutsu/config";
import { createListeners, runState, type StudioEngine } from "./engine";

const API = "/api/admin/simplijutsu";
const POLL_MS = 3_000;
const SESSION_KEY = "alphogen.studio-remplacer";
const RESULT = "run:";

/** `code` picks their sentence, `message` is shown under it. */
const failure = (code: string, message: string) => Object.assign(new Error(message), { code });
async function ask<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API}${path}`, { cache: "no-store", ...init });
  const data = await response.json().catch(() => null) as (T & { code?: string; error?: string }) | null;
  if (!response.ok || !data) throw Object.assign(failure(data?.code ?? "host_timeout", data?.error ?? "Le site n'a pas répondu."), { status: response.status });
  return data;
}
const post = (body: object): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const ACTIVE = ["queued", "running"];
export function stateOf(run: RunView): RunState {
  const { part, parts, percent } = run.progress ?? { part: 0, parts: 1, percent: 0 };
  const at = { pass: Math.max(1, part), passes: Math.max(1, parts), elapsedMs: run.elapsed_ms };
  switch (run.status) {
    case "queued": return runState({ status: "queued", ...at, cancellable: true });
    case "running": return runState({ status: "running", ...at, chunkProgress: part ? percent : 0, cancellable: true, phaseLabel: part ? "" : "Préparation de la carte graphique et du modèle" });
    case "done": return runState({ status: "done", ...at, chunkProgress: 100, resultPath: `${RESULT}${run.id}` });
    case "cancelled": return runState({ status: "cancelled", ...at });
    default: return runState({ status: "failed", ...at, pass: part, error: { code: run.error_code ?? "FAILED", message: failureText(run.error_code) } });
  }
}

/** The last visit, without the choice of a function switched off since: its clip and its takes are kept. */
export function savedSession(text: string | null): object | null {
  const saved = JSON.parse(text ?? "null") as { mode?: string } | null;
  return saved && SWITCHED_OFF.includes(saved.mode ?? "") ? { ...saved, mode: "people" } : saved;
}

/** Our server and our GPU. Nothing is lost when the page closes: runs live in the database, files in private storage. */
export function createServerEngine(): StudioEngine {
  const local = new Map<string, string>();
  const runs = new Map<string, RunState>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const { subscribe, notify } = createListeners();
  const put = (id: string, state: RunState) => { runs.set(id, state); notify(); };
  let disposed = false;

  async function look(id: string) {
    let again = true;
    try {
      const run = await ask<RunView>(`/runs/${id}`);
      if (disposed) return;
      put(id, stateOf(run));
      again = ACTIVE.includes(run.status);
    } catch (error) {
      if (disposed) return;
      // Only an answer that says so means the run is gone: a network failure is asked again.
      if ((error as { status?: number }).status === 404) { put(id, runState({ status: "lost" })); again = false; }
    }
    if (again) timers.set(id, setTimeout(() => void look(id), POLL_MS)); else timers.delete(id);
  }
  const watch = (id: string) => {
    disposed = false; // React runs effects twice in development.
    if (timers.has(id) || runs.get(id)?.resultPath) return;
    timers.set(id, setTimeout(() => void look(id), 0));
  };
  const address = (path: string) => path.startsWith(RESULT) ? `${API}/media?run=${path.slice(RESULT.length)}` : `${API}/media?path=${encodeURIComponent(path)}`;

  return {
    simulated: false,
    subscribe,
    watch,
    async addFile(file) {
      const { bucket, path, token } = await ask<{ bucket: string; path: string; token: string }>("/upload", post({ mime: file.type, size: file.size }));
      const { error } = await createClient().storage.from(bucket).uploadToSignedUrl(path, token, file, { contentType: file.type });
      if (error) throw failure("media_failed", "L'envoi du fichier a échoué.");
      local.set(path, URL.createObjectURL(file));
      return path;
    },
    mediaUrl: path => local.get(path) ?? address(path),
    downloadUrl: path => path.startsWith(RESULT) ? `${address(path)}&download=1` : address(path),
    async start(request) {
      const body = post({ key: crypto.randomUUID(), request });
      const send = () => ask<{ run_id: string }>("/runs", body);
      // No answer at all: the same key is sent once more, which can only find the same render again.
      const { run_id } = await send().catch(error => (error as { status?: number }).status ? Promise.reject(error) : send());
      put(run_id, runState({ status: "queued", passes: request.parts, cancellable: true }));
      watch(run_id);
      return run_id;
    },
    getRun: id => runs.get(id) ?? null,
    async cancel(id) {
      await ask(`/runs/${id}`, { method: "DELETE" });
      clearTimeout(timers.get(id)); timers.delete(id);
      put(id, runState({ status: "cancelled" }));
    },
    async remove(id) {
      const response = await fetch(`/api/admin/comfy/runs/${id}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw failure("failed", "Suppression impossible");
      runs.delete(id);
    },
    session: {
      load: () => savedSession(localStorage.getItem(SESSION_KEY)),
      save: state => localStorage.setItem(SESSION_KEY, JSON.stringify(state)),
    },
    dispose() {
      disposed = true;
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
