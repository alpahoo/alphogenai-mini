"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Podcast, Upload } from "lucide-react";

const API = "/api/admin/podcast-multishot";
const POLL_MS = 15_000;

type PodcastItem = { id: string; title: string | null; language: string; aspect_ratio: string; created_at?: string };

/** Many podcasts share the default title: the creation date tells them apart. */
const created = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" }) : "";
};
type RunItem = { id: string; podcast_id: string; status: string };
type Line = { id?: string; role: string; shot: string; text: string };
type Quote = {
  total_seconds: number; total_cents: number; max_cents: number; within_cap: boolean;
  warnings?: string[]; host_name?: string; guest_name?: string;
  blocks: { index: number; seconds: number; cents: number; prompt: string; lines: Line[] }[];
};
type Block = {
  index: number; seconds: number; cents: number; status: string; video_url: string | null; error: string | null;
  lines?: Line[] | null; editable?: boolean; text_changed?: boolean;
};
type Snapshot = {
  run: { id: string; podcast_id: string; status: string; reserved_cents: number; max_cents: number; final_url: string | null; error: string | null };
  blocks: Block[];
  host_name?: string | null; guest_name?: string | null;
};

const SHOT_NAMES: Record<string, string> = { wide: "wide", host: "close-up", guest: "close-up" };

const IMAGES = [
  ["wide_url", "Wide shot: both hosts, facing the camera"],
  ["host_url", "Host close-up (left), facing the camera"],
  ["guest_url", "Guest close-up (right), facing the camera"],
] as const;

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const button = "rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50";
const quiet = "rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50";
const input = "rounded-md border border-border bg-background px-3 py-2 text-sm";

async function call<T>(body?: Record<string, unknown>, query = ""): Promise<T> {
  const res = await fetch(API + query, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
  return json as T;
}

const PROVIDER_NAMES: Record<string, string> = { fal: "fal.ai", kie: "Kie.ai", muapi: "MuAPI" };

export default function PodcastMultishotPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [provider, setProvider] = useState<string>("muapi");
  const [providerWarning, setProviderWarning] = useState<string | null>(null);
  const [podcasts, setPodcasts] = useState<PodcastItem[]>([]);
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [form, setForm] = useState({
    podcast_id: "", wide_url: "", host_url: "", guest_url: "", host_name: "", guest_name: "", host_look: "", guest_look: "", block_seconds: 30,
  });
  // Lines rewritten before the start, by line id. A change asks for a new free quote.
  const [lineTexts, setLineTexts] = useState<Record<string, string>>({});
  const [quoteStale, setQuoteStale] = useState(false);
  // Lines being rewritten during a run, by block index.
  const [drafts, setDrafts] = useState<Record<number, string[]>>({});
  const [quote, setQuote] = useState<Quote | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Guards the paid buttons against a double click before React re-renders.
  const lock = useRef(false);

  const act = useCallback(async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { lock.current = false; setBusy(false); }
  }, []);

  const loadList = useCallback(async () => {
    const list = await call<{ enabled: boolean; provider?: string; provider_warning?: string | null; podcasts: PodcastItem[]; runs?: RunItem[] }>();
    setProviderWarning(list.provider_warning ?? null);
    setEnabled(list.enabled);
    if (list.provider) setProvider(list.provider);
    setPodcasts(list.podcasts);
    setRuns(list.runs ?? []);
  }, []);

  useEffect(() => { void act(loadList); }, [act, loadList]);

  const runId = snap?.run.id;
  const waiting = !!snap && (snap.run.status === "assembling"
    || (snap.run.status === "active" && snap.blocks.some((b) => b.status === "processing" || b.status === "submitting")));
  useEffect(() => {
    if (!runId || !waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await call<Snapshot>({ action: "poll", run_id: runId });
        // A reply that left before a click must not overwrite what the click returned.
        if (!stopped && !lock.current) setSnap(next);
      } catch { /* retried at the next tick */ }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [runId, waiting]);

  const edit = (key: string, value: string | number) => {
    setForm((f) => ({ ...f, [key]: value }));
    setQuote(null); // the price on screen must match what will be sent
    if (key === "podcast_id") setLineTexts({});
  };
  const nameOf = (role: string, names: { host_name?: string | null; guest_name?: string | null }) =>
    (role === "host" ? names.host_name : names.guest_name) || role;

  const upload = (key: string, file: File | undefined) => file && act(async () => {
    const data = new FormData();
    data.append("file", file);
    const res = await fetch("/api/upload", { method: "POST", body: data });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.url) throw new Error(json.error || "Upload failed (4 MB at most)");
    edit(key, json.url);
  });

  const runAction = (body: Record<string, unknown>) => act(async () => {
    // Refresh even on error: a refused or doubtful send changes the block's status.
    try { setSnap(await call<Snapshot>({ ...body, run_id: runId })); }
    catch (e) {
      setSnap(await call<Snapshot>(undefined, `?run_id=${runId}`).catch(() => snap));
      throw e;
    }
  });

  if (enabled === null) {
    return <p className="text-sm text-muted-foreground">{error ?? "Loading…"}</p>;
  }
  if (!enabled) {
    return <p className="text-sm text-muted-foreground">Multi-shot podcast is switched off (PODCAST_HAPPYWAN_ENABLED).</p>;
  }

  const first = snap?.blocks[0];
  // Same order as the server: blocks edited after their video are redone first.
  const planned = [...(snap?.blocks.filter((b) => b.text_changed) ?? []), ...(snap?.blocks.filter((b) => b.status === "planned") ?? [])];
  const payLabel = (b: Block) => (b.text_changed ? `Redo block ${b.index + 1} with the new text` : `Pay for block ${b.index + 1}`);
  const restCents = planned.reduce((sum, b) => sum + b.cents, 0);
  const allReady = !!snap && snap.blocks.length > 0 && snap.blocks.every((b) => b.status === "ready");
  const active = snap?.run.status === "active";
  const blockBusy = !!snap?.blocks.some((b) => b.status === "processing" || b.status === "submitting");

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold"><Podcast className="h-6 w-6" /> Multi-shot podcast</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          HappyWan 480p via {PROVIDER_NAMES[provider] ?? provider}, enlarged to 720p. The first block is made alone so you can check it before paying for the rest.
        </p>
      </div>

      {providerWarning && <p role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-sm">{providerWarning}</p>}
      {error && <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 px-4 py-2 text-sm">{error}</p>}

      {!snap && (
        <section className="grid gap-4 rounded-lg border border-border bg-card p-5">
          <label className="grid gap-1 text-sm"><span className="font-medium">Podcast (voices already generated)</span>
            <select className={input} value={form.podcast_id} onChange={(e) => edit("podcast_id", e.target.value)}>
              <option value="">Choose…</option>
              {podcasts.map((p) => (
                <option key={p.id} value={p.id}>
                  {[p.title || p.id, created(p.created_at), p.language, p.aspect_ratio].filter(Boolean).join(" · ")}
                </option>
              ))}
            </select>
          </label>
          {IMAGES.map(([key, label]) => (
            <div key={key} className="grid gap-1 text-sm"><label htmlFor={key} className="font-medium">{label}</label>
              <div className="flex items-center gap-2">
                <input id={key} className={`${input} min-w-0 flex-1`} placeholder="https://…" value={form[key]} onChange={(e) => edit(key, e.target.value)} />
                <label className={`${quiet} flex cursor-pointer items-center gap-1`}><Upload className="h-4 w-4" /> Upload
                  <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" aria-label={`Upload: ${label}`}
                    disabled={busy} onChange={(e) => { void upload(key, e.target.files?.[0]); e.target.value = ""; }} />
                </label>
              </div>
            </div>
          ))}
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1 text-sm"><span className="font-medium">Host first name (left)</span>
              <input className={input} maxLength={40} placeholder="Paul (blank: the podcast's name)" value={form.host_name} onChange={(e) => edit("host_name", e.target.value)} /></label>
            <label className="grid gap-1 text-sm"><span className="font-medium">Guest first name (right)</span>
              <input className={input} maxLength={40} placeholder="Julie (blank: the podcast's name)" value={form.guest_name} onChange={(e) => edit("guest_name", e.target.value)} /></label>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <label className="grid gap-1 text-sm"><span className="font-medium">Host, in a few words (English)</span>
              <input className={input} maxLength={160} placeholder="man, short dark hair, navy turtleneck" value={form.host_look} onChange={(e) => edit("host_look", e.target.value)} /></label>
            <label className="grid gap-1 text-sm"><span className="font-medium">Guest, in a few words (English)</span>
              <input className={input} maxLength={160} placeholder="woman, long curly hair, olive top" value={form.guest_look} onChange={(e) => edit("guest_look", e.target.value)} /></label>
            <label className="grid gap-1 text-sm"><span className="font-medium">Longest block</span>
              <select className={input} value={form.block_seconds} onChange={(e) => edit("block_seconds", Number(e.target.value))}>
                {[15, 30, 45].map((s) => <option key={s} value={s}>{s} seconds</option>)}
              </select></label>
          </div>
          <button className={`${button} w-fit`} disabled={busy || !form.podcast_id} onClick={() => act(async () => {
            setQuote(null);
            setQuote(await call<Quote>({ action: "quote", ...form, line_texts: lineTexts }));
            setQuoteStale(false);
          })}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Working" /> : quoteStale ? "Update the price after your edits (free)" : "Get the price (free)"}
          </button>

          {quote && (
            <div className="grid gap-3 border-t border-border pt-4 text-sm">
              <p className="font-medium">
                {quote.total_seconds} s in {quote.blocks.length} block(s): {usd(quote.total_cents)} at list price (cap {usd(quote.max_cents)})
              </p>
              {quote.warnings?.map((w) => <p key={w} role="alert" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">{w}</p>)}
              <p className="text-muted-foreground">You can change the text of any line below, then update the price. The new duration is estimated from the recorded voice.</p>
              {quote.blocks.map((b) => (
                <details key={b.index} className="rounded-md border border-border p-3" open={b.index === 0}>
                  <summary className="cursor-pointer">Block {b.index + 1}: {b.seconds} s, {usd(b.cents)}</summary>
                  <div className="mt-2 grid gap-2">{b.lines.map((l) => (
                    <label key={l.id} className="grid gap-1"><span className="text-xs text-muted-foreground">{nameOf(l.role, quote)} · {SHOT_NAMES[l.shot] ?? l.shot}</span>
                      <textarea className={input} rows={2} maxLength={600} value={lineTexts[l.id ?? ""] ?? l.text}
                        onChange={(e) => { setLineTexts((t) => ({ ...t, [l.id ?? ""]: e.target.value })); setQuoteStale(true); }} />
                    </label>
                  ))}</div>
                  <details className="mt-2"><summary className="cursor-pointer text-xs text-muted-foreground">Prompt sent</summary>
                    <p className="mt-1 text-xs text-muted-foreground">{b.prompt}</p></details>
                </details>
              ))}
              {quoteStale ? <p className="font-medium">Text changed: update the price above before paying.</p> : quote.within_cap ? (
                <button className={`${button} w-fit`} disabled={busy} onClick={() => act(async () => {
                  setSnap(await call<Snapshot>({ action: "start", ...form, line_texts: lineTexts, confirm_cents: quote.total_cents }));
                })}>
                  Pay for block 1 only ({usd(quote.blocks[0].cents)})
                </button>
              ) : <p>Above the cap: shorten the podcast.</p>}
            </div>
          )}

          {runs.length > 0 && (
            <div className="border-t border-border pt-4 text-sm">
              <p className="mb-2 font-medium">Previous runs</p>
              <ul className="space-y-1">{runs.map((r) => (
                <li key={r.id} className="flex items-center gap-3">
                  <button className={quiet} disabled={busy} onClick={() => act(async () => { setDrafts({}); setSnap(await call<Snapshot>(undefined, `?run_id=${r.id}`)); })}>Open</button>
                  <span>{podcasts.find((p) => p.id === r.podcast_id)?.title || r.podcast_id} · {r.status}</span>
                </li>
              ))}</ul>
            </div>
          )}
        </section>
      )}

      {snap && (
        <section className="grid gap-4 rounded-lg border border-border bg-card p-5 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">Run {snap.run.status} · {usd(snap.run.reserved_cents)} engaged of {usd(snap.run.max_cents)}</p>
            <button className={quiet} disabled={busy} onClick={() => { setSnap(null); setQuote(null); setDrafts({}); void act(loadList); }}>Back to the list</button>
          </div>
          {snap.run.error && <p className="text-red-400">{snap.run.error}</p>}
          {snap.blocks.map((b) => (
            <div key={b.index} className="grid gap-2 rounded-md border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="flex items-center gap-2">Block {b.index + 1} · {b.seconds} s · {b.status}
                  {(b.status === "processing" || b.status === "submitting") && <Loader2 className="h-4 w-4 animate-spin" />}</span>
                {active && ["ready", "failed", "uncertain"].includes(b.status) && (
                  <button className={quiet} disabled={busy} onClick={() => {
                    const doubt = b.status === "uncertain";
                    if (!window.confirm(doubt
                      ? `This block may already be billed. Have you checked the provider's dashboard (MuAPI, fal.ai or Kie.ai)? Redo it for ${usd(b.cents)}?`
                      : `Redo block ${b.index + 1} for ${usd(b.cents)}? The current one will be replaced.`)) return;
                    void runAction({ action: "redo", block_index: b.index, confirm_cents: b.cents, ...(doubt ? { checked_with_provider: true } : {}) });
                  }}>Redo ({usd(b.cents)})</button>
                )}
              </div>
              {b.error && <p className="text-red-400">{b.error}</p>}
              {b.text_changed && <p className="text-amber-400">The text below has changed: this video still has the old text. Redo it to use the new one.</p>}
              {b.video_url && <video className="w-full rounded-md" src={b.video_url} controls preload="metadata" />}
              {b.lines && !drafts[b.index] && (
                <div className="grid gap-1">
                  <ul className="space-y-1 text-muted-foreground">{b.lines.map((l, i) => (
                    <li key={i}><span className="text-xs">{nameOf(l.role, snap)} · {SHOT_NAMES[l.shot] ?? l.shot}:</span> {l.text}</li>
                  ))}</ul>
                  {b.editable && (
                    <button className={`${quiet} w-fit`} disabled={busy} onClick={() => setDrafts((d) => ({ ...d, [b.index]: b.lines!.map((l) => l.text) }))}>
                      Edit the text (free)
                    </button>
                  )}
                </div>
              )}
              {b.lines && drafts[b.index] && (
                <div className="grid gap-2">
                  {b.lines.map((l, i) => (
                    <label key={i} className="grid gap-1"><span className="text-xs text-muted-foreground">{nameOf(l.role, snap)} · {SHOT_NAMES[l.shot] ?? l.shot}</span>
                      <textarea className={input} rows={2} maxLength={600} value={drafts[b.index][i]}
                        onChange={(e) => setDrafts((d) => ({ ...d, [b.index]: d[b.index].map((t, j) => (j === i ? e.target.value : t)) }))} />
                    </label>
                  ))}
                  <div className="flex flex-wrap gap-2">
                    <button className={quiet} disabled={busy} onClick={() => {
                      const texts = drafts[b.index];
                      void act(async () => {
                        setSnap(await call<Snapshot>({ action: "edit_block", run_id: runId, block_index: b.index, texts }));
                        setDrafts((d) => { const next = { ...d }; delete next[b.index]; return next; });
                      });
                    }}>Save the text (free)</button>
                    <button className={quiet} disabled={busy} onClick={() => setDrafts((d) => { const next = { ...d }; delete next[b.index]; return next; })}>Cancel</button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {b.status === "planned" ? "The duration and price are updated when you save." : "After saving, the block is redone with the new text when you pay for it; the current video stays until then."}
                  </p>
                </div>
              )}
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            {active && first?.status === "ready" && planned.length > 1 && (
              <button className={quiet} disabled={busy || Object.keys(drafts).length > 0} onClick={() => runAction({ action: "continue", only_next: true, confirm_cents: planned[0].cents })}>
                {payLabel(planned[0])} only ({usd(planned[0].cents)})
              </button>
            )}
            {active && first?.status === "ready" && planned.length > 0 && (
              <button className={button} disabled={busy || Object.keys(drafts).length > 0} onClick={() => runAction({ action: "continue", confirm_cents: restCents })}>
                {planned.length === 1 ? `${payLabel(planned[0])} (${usd(restCents)})` : `Pay for these ${planned.length} blocks (${usd(restCents)})`}
              </button>
            )}
            {(active || snap.run.status === "failed" || snap.run.status === "assembling") && allReady && (
              <button className={snap.run.status === "assembling" ? quiet : button} disabled={busy} onClick={() => runAction({ action: "assemble" })}>
                {snap.run.status === "assembling" ? "Restart the assembly (after 30 min)" : "Assemble the final video"}
              </button>
            )}
            {(active || snap.run.status === "failed") && (
              <button className={quiet} disabled={busy || blockBusy} onClick={() => {
                if (window.confirm("Close this run? Blocks already made stay billed.")) void runAction({ action: "cancel" });
              }}>Close this run</button>
            )}
          </div>
          {snap.run.status === "assembling" && <p className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Assembling the final video…</p>}
          {snap.run.final_url && (
            <div className="grid gap-2"><p className="font-medium">Final video</p>
              <video className="w-full rounded-md" src={snap.run.final_url} controls preload="metadata" />
              <a className="underline" href={snap.run.final_url} target="_blank" rel="noreferrer">Open the file</a></div>
          )}
        </section>
      )}
    </div>
  );
}
