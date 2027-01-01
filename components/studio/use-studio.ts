"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { findModel, modelForTemplateVersion, STUDIO_MODELS, type StudioModel } from "@/lib/studio/catalog";
import { defaultValues, resolveVariant, submissionParams, validateValues, valuesFromRun, type ParamValues } from "@/lib/studio/manifest";
import { frenchManifest } from "@/lib/studio/french";
import { RunSelection } from "@/lib/studio/run-selection";
import { referenceAfterRunDelete } from "@/lib/studio/reference-library";
import { isActive, pollDelay } from "@/lib/studio/status";
import { anySignal, startRunPolling } from "@/lib/studio/run-poller";
import type { Readiness, ReferenceImage, SignedMedia, StudioAsset, StudioRun } from "./types";
import { parseServerBlockers, studioBlockers } from "@/lib/studio/blockers";
import { useStudioAssistant } from "./use-assistant";
import { applyBuiltinPreset, presetNotice, type BuiltinPreset } from "@/lib/studio/builtin-presets";

async function json<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? "Request failed");
  return data as T;
}

function setQuery(next: Record<string, string | null>) {
  const url = new URL(window.location.href);
  for (const [k, v] of Object.entries(next)) {
    if (v) url.searchParams.set(k, v); else url.searchParams.delete(k);
  }
  window.history.replaceState(null, "", url.toString());
}

export function useStudio() {
  const [model, setModelState] = useState<StudioModel>(STUDIO_MODELS[0]);
  // French labels only: keys, values and bounds are those of the server.
  const manifest = useMemo(() => model.manifest && frenchManifest(model.manifest), [model]);
  const [values, setValues] = useState<ParamValues>(() => manifest ? defaultValues(manifest) : {});
  const [reference, setReference] = useState<ReferenceImage | null>(null);
  const [readiness, setReadiness] = useState<Readiness>({ ready: false, reason: "Checking GPU authorization…", allowance: null, loaded: false });
  const [history, setHistory] = useState<StudioRun[] | null>(null);
  const [historyError, setHistoryError] = useState("");
  const [current, setCurrent] = useState<StudioRun | null>(null);
  const [media, setMedia] = useState<Record<string, SignedMedia>>({});
  const [busy, setBusy] = useState<"idle" | "submitting" | "uploading">("idle");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const pendingKey = useRef<string | null>(null);
  const [compareWith, setCompareWith] = useState<string | null>(null);
  const modelRef = useRef(model);
  modelRef.current = model;

  // Readiness is per template: each runtime has its own server gate.
  const refreshReadiness = useCallback(async () => {
    const slug = model.slug;
    if (!model.manifest) { setReadiness({ ready: false, reason: model.pendingReason ?? "Not available", allowance: null, loaded: true }); return; }
    try {
      const d = await json<{ ready: boolean; reason?: string; error?: string; blockers?: unknown; allowance?: Readiness["allowance"]; licence_confirmed?: boolean; cost?: Readiness["cost"] }>(
        await fetch(`/api/admin/comfy/runs?template=${encodeURIComponent(slug)}`, { cache: "no-store" }));
      if (modelRef.current.slug !== slug) return;
      setReadiness({ ready: d.ready === true, reason: d.reason ?? d.error ?? "", blockers: parseServerBlockers(d.blockers), allowance: d.allowance ?? null, loaded: true, licence_confirmed: d.licence_confirmed, cost: d.cost ?? null });
    } catch { setReadiness({ ready: false, reason: "GPU authorization status unavailable", allowance: null, loaded: true }); }
  }, [model]);

  const refreshHistory = useCallback(async () => {
    try {
      const d = await json<{ items: StudioRun[] }>(await fetch("/api/admin/comfy/history?limit=30&previews=1", { cache: "no-store" }));
      setHistory(d.items); setHistoryError("");
      return d.items;
    } catch (e) { setHistory(h => h ?? []); setHistoryError(e instanceof Error ? e.message : "History unavailable"); return null; }
  }, []);

  // The selected run (URL ?run=) is the only one whose responses may update the screen.
  const selection = useRef(new RunSelection<StudioRun>()).current;

  const applyRun = useCallback((run: StudioRun) => {
    setCurrent(run);
    setHistory(h => h?.some(r => r.id === run.id) ? h.map(r => r.id === run.id ? { ...r, ...run } : r) : h);
  }, []);

  /** Fetch a run; applied only while it is still selected (stale responses and errors are dropped). */
  const loadRun = useCallback((id: string, onError: (e: unknown) => void) => selection.load(id,
    async (runId, signal) => {
      const d = await json<{ run: StudioRun; assets: StudioAsset[] }>(await fetch(`/api/admin/comfy/runs/${encodeURIComponent(runId)}`, { cache: "no-store", signal }));
      return { ...d.run, assets: d.assets ?? [] };
    },
    applyRun,
    onError), [selection, applyRun]);

  const openRun = useCallback(async (id: string) => {
    setError(""); setQuery({ run: id });
    selection.select(id);
    // Placeholder for the newly selected run: no media or download of the previous run stays on screen.
    setCurrent(c => c?.id === id ? c : { id, status: "loading", error_code: null, generation_seconds: null, assets: [] });
    const run = await loadRun(id, () => { setCurrent(null); setError("Cette création est indisponible."); });
    // Opening a run from another model switches the Create panel to that model.
    if (run) {
      const target = modelForTemplateVersion(run.template_version);
      if (target.slug !== modelRef.current.slug && target.manifest) {
        setModelState(target); setQuery({ model: target.slug });
        setValues(defaultValues(target.manifest)); setReference(null);
      }
    }
  }, [loadRun, selection]);

  // Initial load: model, run from URL (keeps the old /admin/workflows/minimax-h3?run= links working).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const m = findModel(q.get("model"));
    if (m?.manifest) { setModelState(m); setValues(defaultValues(m.manifest)); }
    const run = q.get("run");
    if (run) void openRun(run);
    // No run in the URL: reopen the most recent still-active run so it is polled (and expired by the server if abandoned)
    // instead of silently keeping Generate disabled. Reopening only reads status; it never dispatches or reserves.
    void refreshHistory().then(items => {
      if (run || !items || selection.current) return;
      const active = items.find(r => isActive(r.status));
      if (active) void openRun(active.id);
    });
  }, [openRun, refreshHistory, selection]);

  useEffect(() => {
    setReadiness(r => ({ ...r, ready: false, loaded: false, reason: "Checking GPU authorization…" }));
    void refreshReadiness();
  }, [refreshReadiness]);

  // Poll only the selected active run, only while the tab is visible, until a terminal state.
  // The loop owns its timer (lib/studio/run-poller.ts): a stale response, a hung request or a
  // hidden tab can no longer leave the screen on "Generating" after the run has failed.
  const currentId = current?.id ?? null;
  const currentActive = !!current && isActive(current.status);
  const currentRef = useRef(current);
  currentRef.current = current;
  const pollError = useRef(false);
  useEffect(() => {
    const run = currentRef.current;
    if (!currentId || !currentActive || !run || run.id !== currentId) return;
    const clearPollError = () => { if (pollError.current) { pollError.current = false; setError(""); } };
    const poller = startRunPolling<StudioRun>({
      run,
      fetchRun: (id, timeoutSignal) => new Promise<StudioRun | null>((resolve, reject) => {
        void selection.load(id,
          async (runId, signal) => {
            const d = await json<{ run: StudioRun; assets: StudioAsset[] }>(await fetch(`/api/admin/comfy/runs/${encodeURIComponent(runId)}`,
              { cache: "no-store", signal: anySignal(signal, timeoutSignal) }));
            return { ...d.run, assets: d.assets ?? [] };
          },
          applyRun,
          e => reject(e),
        ).then(resolve, reject);
      }),
      isActive, delay: pollDelay,
      onUpdate: clearPollError,
      onTerminal: () => { clearPollError(); void refreshHistory(); void refreshReadiness(); },
      onTransientError: () => { pollError.current = true; setError("Connexion perdue un instant. Nouvel essai en cours…"); },
      onStop: reason => {
        if (reason === "errors" || reason === "max_age") {
          pollError.current = true;
          setError("Le suivi automatique s'est arrêté. Rechargez la page pour revoir cette création.");
        }
      },
    });
    const onVisible = () => { if (document.visibilityState === "visible") poller.wake(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); poller.stop(); };
  }, [currentId, currentActive, selection, applyRun, refreshHistory, refreshReadiness]);

  const selectModel = useCallback((slug: string) => {
    const m = findModel(slug); if (!m || m.slug === modelRef.current.slug) return;
    setModelState(m); setQuery({ model: slug });
    if (m.manifest) setValues(defaultValues(m.manifest));
    setReference(null); setError("");
  }, []);

  const setValue = useCallback((key: string, value: string | number) => setValues(v => ({ ...v, [key]: value })), []);

  const errors = useMemo(() => manifest ? validateValues(manifest, values) : {}, [manifest, values]);
  const variant = manifest ? resolveVariant(manifest, values, !!reference) : null;
  const activeRun = current && isActive(current.status) ? current : (history ?? []).find(r => isActive(r.status)) ?? null;

  // Every reason Generate is disabled, grouped by who can fix it (form, wait, owner).
  const blockerList = studioBlockers({
    modelAvailable: model.availability === "available" && !!manifest, pendingReason: model.pendingReason,
    readiness, activeRun: !!activeRun, hasVariant: !!variant, errors,
  });
  const blockers = blockerList.map(b => b.message);
  const canGenerate = blockers.length === 0 && busy === "idle";

  const generate = useCallback(async () => {
    if (!manifest || !canGenerate) return;
    setBusy("submitting"); setError(""); setNotice("");
    // Same key on a network retry → the server returns the same run (no second GPU permit).
    pendingKey.current ??= crypto.randomUUID();
    try {
      const d = await json<{ run_id: string; dispatched: boolean }>(await fetch("/api/admin/comfy/runs", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ template: model.slug, idempotency_key: pendingKey.current, params: submissionParams(manifest, values, reference?.path ?? null) }),
      }));
      pendingKey.current = null;
      selection.select(d.run_id);
      setCurrent({ id: d.run_id, status: "queued", dispatched: d.dispatched, error_code: null, generation_seconds: null, created_at: new Date().toISOString(), params_effective: values, assets: [], template_version: `${model.slug}@${manifest.version}` });
      setQuery({ run: d.run_id });
      if (!d.dispatched) setNotice("Création réservée, mais pas encore envoyée. Appuyez sur « Renvoyer la demande » : rien n'est réservé une deuxième fois.");
      void refreshHistory(); void refreshReadiness();
    } catch (e) {
      setError(e instanceof Error ? e.message : "La création est indisponible pour le moment.");
      // The server checks that the attached image still exists: if it does not, detach it so the next try cannot repeat the error.
      if (e instanceof Error && /no longer exists/i.test(e.message)) setReference(null);
      if (e instanceof Error && /refused|Invalid|policy|supported/i.test(e.message)) pendingKey.current = null;
    } finally { setBusy("idle"); }
  }, [canGenerate, manifest, model.slug, reference, refreshHistory, refreshReadiness, selection, values]);

  const retryDispatch = useCallback(async (id: string) => {
    setError("");
    const res = await fetch(`/api/admin/comfy/runs/${encodeURIComponent(id)}`, { method: "POST" });
    if (res.ok) { setNotice("Demande envoyée."); void loadRun(id, () => undefined); } else setError("L'envoi n'a pas marché. La réservation est gardée : réessayez dans un moment.");
  }, [loadRun]);

  /** Attach a private reference. Image-to-video exists only in turbo: switch explicitly and say so. */
  const attachReference = useCallback((path: string, previewUrl: string, name: string) => {
    setReference(prev => { if (prev?.previewUrl.startsWith("blob:")) URL.revokeObjectURL(prev.previewUrl); return { path, previewUrl, name }; });
    if (manifest && !resolveVariant(manifest, values, true)) {
      const quality = manifest.params.find(p => p.key === "quality")?.options?.find(o => resolveVariant(manifest, { ...values, quality: o }, true));
      if (quality) { setValues(v => ({ ...v, quality })); setNotice("Qualité passée en Turbo : c'est la seule possible avec une image de départ."); }
    }
  }, [manifest, values]);

  const uploadReference = useCallback(async (file: File) => {
    const ref = manifest?.studio?.reference;
    if (!ref) return;
    if (!ref.accept.includes(file.type)) { setError("Choisissez une image PNG, JPEG ou WebP."); return; }
    if (file.size > ref.maxBytes) { setError("L'image dépasse 10 Mo."); return; }
    setBusy("uploading"); setError("");
    const previewUrl = URL.createObjectURL(file);
    try {
      const form = new FormData(); form.append("file", file);
      const d = await json<{ storage_path: string }>(await fetch("/api/upload?bucket=references", { method: "POST", body: form }));
      attachReference(d.storage_path, previewUrl, file.name);
    } catch (e) { URL.revokeObjectURL(previewUrl); setError(e instanceof Error ? e.message : "Upload failed"); }
    finally { setBusy("idle"); }
  }, [manifest, attachReference]);

  /** A reference chosen from the permanent library: same attach path as an upload, nothing is uploaded or generated. */
  const selectLibraryReference = useCallback((item: { path: string; name: string; thumb_url: string | null }) => {
    if (!manifest?.studio?.reference) return;
    setError("");
    attachReference(item.path, item.thumb_url ?? "", item.name);
  }, [manifest, attachReference]);

  const clearReference = useCallback(() => setReference(prev => { if (prev) URL.revokeObjectURL(prev.previewUrl); return null; }), []);

  /** Permanent deletion of a finished generation (files and records). Gates, budgets and reservations are untouched. */
  const removeRun = useCallback(async (id: string): Promise<boolean> => {
    setError("");
    try {
      const res = await fetch(`/api/admin/comfy/runs/${encodeURIComponent(id)}`, { method: "DELETE" });
      const d = await res.json().catch(() => ({})) as { error?: string; reference_removed?: string | null };
      if (!res.ok) throw new Error(d.error ?? "Delete failed");
      // A one-off upload deleted with its run must not stay attached: it no longer exists in storage.
      // A library reference is never reported as removed, so it stays.
      const removed = d.reference_removed;
      if (removed) setReference(prev => { const next = referenceAfterRunDelete(prev, removed); if (prev && !next && prev.previewUrl.startsWith("blob:")) URL.revokeObjectURL(prev.previewUrl); return next; });
      if (selection.current === id) { selection.select(null); setCurrent(null); setQuery({ run: null }); }
      setNotice("Création supprimée.");
      await refreshHistory();
      return true;
    } catch (e) { setError(e instanceof Error ? e.message : "Delete failed"); return false; }
  }, [refreshHistory, selection]);

  const signMedia = useCallback(async (assetId: string, opts?: { download?: boolean; force?: boolean }) => {
    const cached = media[assetId];
    if (!opts?.download && !opts?.force && cached && cached.expiresAt - Date.now() > 60_000) return cached.url;
    const d = await json<{ url: string; expires_in: number }>(await fetch(`/api/admin/comfy/media/${encodeURIComponent(assetId)}${opts?.download ? "?download=1" : ""}`, { cache: "no-store" }));
    if (!opts?.download) setMedia(m => ({ ...m, [assetId]: { url: d.url, expiresAt: Date.now() + d.expires_in * 1000 } }));
    return d.url;
  }, [media]);

  const download = useCallback(async (assetId: string) => {
    try {
      const url = await signMedia(assetId, { download: true });
      const a = document.createElement("a"); a.href = url; a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove();
    } catch { setError("Le téléchargement est indisponible. Réessayez."); }
  }, [signMedia]);

  const reuse = useCallback((run: StudioRun, keepSeed: boolean) => {
    if (!manifest) return;
    setValues(valuesFromRun(manifest, run.params_effective, keepSeed));
    // A private reference from another run is not re-attached automatically.
    setReference(null);
    setNotice(keepSeed ? "Réglages repris, avec la même graine. Rien n'est lancé." : "Réglages repris, avec une nouvelle graine au hasard. Rien n'est lancé.");
  }, [manifest]);

  // Comparison is per displayed run: switching runs resets it.
  useEffect(() => setCompareWith(null), [current?.id]);

  /** Completed runs of the same template, with an original, other than `runId`. */
  const compareCandidates = useCallback((runId: string) => {
    const template = (history ?? []).find(r => r.id === runId)?.template_version ?? current?.template_version;
    return (history ?? []).filter(r => r.id !== runId && r.status === "done" && r.template_version === template
      && (r.assets ?? []).some(a => a.role === "raw"));
  }, [current?.template_version, history]);

  const applyValues = useCallback((next: ParamValues) => setValues(v => ({ ...v, ...next })), []);
  /** Full replacement (assistant accept): a cleared seed must disappear, not be merged back. */
  const replaceValues = useCallback((next: ParamValues) => setValues({ ...next }), []);

  /** Built-in preset: settings the model declares, prompt only when empty. Form change only, never a generation. */
  const applyPreset = useCallback((preset: BuiltinPreset) => {
    if (!manifest) return;
    const result = applyBuiltinPreset(manifest, values, preset, !!reference);
    setValues(result.values);
    setError("");
    setNotice(presetNotice(manifest, preset, result));
  }, [manifest, values, reference]);

  // C2a assistant: proposals over the current form only; accepting never generates.
  const assistantCtx = useMemo(() => manifest && model.availability === "available"
    ? { model, manifest, values, hasReference: !!reference, referenceId: reference?.path ?? null, referenceName: reference?.name ?? null } : null,
  [manifest, model, reference, values]);
  const assistant = useStudioAssistant(assistantCtx, replaceValues);

  return {
    model, manifest, values, setValue, applyValues, applyPreset, selectModel, errors, variant,
    reference, uploadReference, selectLibraryReference, clearReference,
    readiness, refreshReadiness, history, historyError, refreshHistory, current, openRun, activeRun,
    generate, canGenerate, blockers, blockerList, busy, error, setError, notice, setNotice, retryDispatch, removeRun,
    media, signMedia, download, reuse, compareWith, setCompareWith, compareCandidates,
    assistant,
  };
}

export type StudioState = ReturnType<typeof useStudio>;
