"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookImage, Clapperboard, Loader2, Upload, X } from "lucide-react";
import {
  CAMERAS, LANGUAGES, MAX_IMAGES, MAX_NOTE, MAX_OFFSCREEN, MAX_SCENE, MAX_SCRIPT, MAX_VIDEOS, MAX_VOICES, TAKE_ASPECTS, TAKE_PROVIDERS, TAKE_RESOLUTIONS, TAKE_SECONDS,
  VOICE_MIN_SECONDS, sentVideoSeconds, type TakeInputs, type TakeMode, type TakeProvider, type TakeReference,
} from "@/lib/single-take";
import { VOICE_SAMPLE_SECONDS, voiceSampleFrom } from "@/lib/voice-sample";
import {
  EMPTY_BIBLE, STORAGE_KEY, bibleWarnings, findEntry, linkMention, newEntry, readStoredBibles, sentImages,
  type Bible, type BibleWarning, type StoredBibles,
} from "@/lib/single-take-library";
import { characters } from "@/lib/single-take-director";
import { DirectorNotes, DirectorPanel, TakeReview } from "./director";
import { BibleCheck, ReferenceWizard, SkippedShots, entryAnchor, stepOfKind } from "./reference-wizard";
import { ScriptEditor } from "./script-editor";

const API = "/api/admin/single-take";
const POLL_MS = 15_000;

/** `inputs` is exactly what was priced: the same is sent when paying. */
type Quote = { id: string; inputs: TakeInputs; cents: number; credits?: number; max_cents: number; within_cap: boolean; prompt: string; warnings: string[] };
type Take = {
  id: string; status: "submitting" | "processing" | "ready" | "failed" | "uncertain"; seconds: number; resolution: string; cents: number; billed_cents: number | null;
  video_url: string | null; error: string | null; can_check: boolean; created_at: string; inputs: TakeInputs;
};

const EMPTY: TakeInputs = {
  provider: "muapi", mode: "image", image_url: "", images: [], videos: [], voices: [], voices_agreed: false, video_url: "", video_seconds: 0, aspect: "16:9",
  scene: "", offscreen: "", script: "", camera: "push_in", language: "fr", seconds: 15, resolution: "480p",
};
const MODES: [TakeMode, string, string][] = [
  ["image", "One image", "It is the exact first frame. The model invents the voices."],
  ["references", "References and voices", "Images, videos and recorded voices to follow. The first frame may differ."],
  ["extend", "An existing video", "Adds 5 to 45 seconds, to go past the 45-second limit."],
];
const IMAGE_TYPES = "image/png,image/jpeg,image/webp";
const VIDEO_TYPES = "video/mp4,video/quicktime";
/** The server refuses bigger requests before our code can answer. */
const MAX_UPLOAD_BYTES = 4_400_000;
const STATUS: Record<Take["status"], string> = {
  submitting: "Sending", processing: "Being made", ready: "Ready", failed: "Not made", uncertain: "To be checked",
};
const SCRIPT_EXAMPLE = `0-4s: Vincent looks up, calm: "Nom. Prénom." Theo, off camera: "Morel. Théo."
4-7s: Silence. Vincent holds his gaze.
7-12s: Vincent, quietly: "Le badge, tu l'as eu où ?"`;

const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
/** MuAPI sometimes bills less than its own rule when a video is sent. */
const quoteIsMaximum = (q: Quote) => q.inputs.provider === "muapi" && sentVideoSeconds(q.inputs) > 0;
const isOpen = (t: Take) => t.status === "submitting" || t.status === "processing";
const button = "rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50";
const quiet = "rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50";
const input = "w-full min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm";
const alertBox = "rounded-md border px-4 py-2 text-sm";

async function call<T>(body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(API, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Error ${res.status}`);
  return json as T;
}

/** How long a video lasts, read by the browser: the providers bill the seconds of the videos they are sent. */
function videoLength(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const fail = () => done(() => reject(new Error("The length of a video cannot be read. Check its address, or use an MP4 (H.264) file.")));
    const timer = setTimeout(fail, 20_000);
    const done = (end: () => void) => { clearTimeout(timer); video.onloadedmetadata = null; video.onerror = null; video.removeAttribute("src"); end(); };
    video.preload = "metadata";
    video.onloadedmetadata = () => { const s = video.duration; if (Number.isFinite(s) && s > 0) done(() => resolve(s)); else fail(); };
    video.onerror = fail;
    video.src = url.trim();
  });
}

async function withVideoLengths(form: TakeInputs): Promise<TakeInputs> {
  if (form.mode === "extend") return { ...form, video_seconds: await videoLength(form.video_url) };
  if (form.mode !== "references") return form;
  return { ...form, videos: await Promise.all(form.videos.map(async (v) => ({ ...v, seconds: await videoLength(v.url) }))) };
}

/** Sends one file and returns its public address. */
async function send(file: File): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("This file is over 4 MB: make it smaller, or paste its https:// address.");
  const data = new FormData();
  data.append("file", file);
  const res = await fetch("/api/upload", { method: "POST", body: data });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.url) throw new Error(json.error || "The upload failed.");
  return json.url;
}

function FileButton({ label, text = "Upload", accept, disabled, onFile }: { label: string; text?: string; accept: string; disabled: boolean; onFile: (file: File) => void }) {
  return (
    <label className={`${quiet} flex shrink-0 cursor-pointer items-center gap-1 focus-within:ring-2 focus-within:ring-primary`}><Upload className="h-4 w-4" /> {text}
      <input type="file" accept={accept} className="sr-only" aria-label={label} disabled={disabled}
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onFile(file); }} />
    </label>
  );
}

function Preview({ url }: { url: string }) {
  if (!url.startsWith("https://")) return null;
  // eslint-disable-next-line @next/next/no-img-element -- any public address, only previewed here
  return <img src={url} alt="" className="mt-2 max-h-40 w-fit max-w-full rounded-md" />;
}

function References<T extends TakeReference>({ title, hint, items, blank, max, accept, disabled, onChange, onFile }: {
  title: string; hint: string; items: T[]; blank: T; max: number; accept: string; disabled: boolean;
  onChange: (items: T[]) => void; onFile: (file: File) => void;
}) {
  const set = (n: number, patch: Partial<TakeReference>) => onChange(items.map((x, k) => (k === n ? { ...x, ...patch } : x)));
  return (
    <div className="grid gap-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{title}</span>
        {items.length < max && <div className="flex gap-2">
          <button type="button" className={quiet} disabled={disabled} onClick={() => onChange([...items, blank])}>Paste an address</button>
          <FileButton label={`Upload: ${title}`} accept={accept} disabled={disabled} onFile={onFile} /></div>}
      </div>
      {items.map((r, n) => (
        <div key={n} className="grid gap-2 rounded-md border border-border p-2">
          <div className="flex items-center gap-2">
            <input className={`${input} flex-1`} placeholder="https://…" aria-label={`${title} ${n + 1}: address`} value={r.url} onChange={(e) => set(n, { url: e.target.value })} />
            <button type="button" className={quiet} aria-label={`Remove: ${title} ${n + 1}`} onClick={() => onChange(items.filter((_, k) => k !== n))}><X className="h-4 w-4" /></button>
          </div>
          <textarea className={input} rows={4} maxLength={MAX_NOTE} placeholder={`What to take from it, in English: ${hint}`} aria-label={`${title} ${n + 1}: what to take from it`} value={r.note} onChange={(e) => set(n, { note: e.target.value })} />
          {accept === IMAGE_TYPES && <Preview url={r.url} />}
        </div>))}
    </div>
  );
}

function Voices({ form, edit, act, busy }: {
  form: TakeInputs; busy: boolean;
  edit: (patch: Partial<TakeInputs> | ((now: TakeInputs) => Partial<TakeInputs>)) => void;
  act: (work: () => Promise<void>) => Promise<void>;
}) {
  return (
    <div className="grid gap-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">Voices (optional)</span>
        {form.voices.length < MAX_VOICES && <FileButton text="Add a voice" label="Add a voice recording" accept="audio/*,video/mp4,video/quicktime" disabled={busy} onFile={(f) => act(async () => {
          const sample = await voiceSampleFrom(f);
          if (sample.seconds < VOICE_MIN_SECONDS) throw new Error(`The recording must last ${VOICE_MIN_SECONDS} seconds or more.`);
          const url = await send(sample.file);
          edit((now) => ({ voices: [...now.voices, { url, name: "", seconds: sample.seconds }], voices_agreed: false }));
        })} />}
      </div>
      <p className="text-xs text-muted-foreground">One person speaking alone, without music, for 5 to {VOICE_SAMPLE_SECONDS} seconds. The model imitates this voice: it does not play the recording itself.</p>
      {form.voices.map((v, n) => (
        <div key={v.url} className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2">
          <input className={`${input} flex-1 basis-40`} maxLength={40} aria-label={`Voice ${n + 1}: character`} placeholder="Character, as in the script: THEO" value={v.name}
            onChange={(e) => edit({ voices: form.voices.map((x, k) => (k === n ? { ...x, name: e.target.value } : x)) })} />
          <audio src={v.url} controls preload="none" className="h-9 max-w-full" />
          <span className="text-xs text-muted-foreground">{v.seconds} s</span>
          <button type="button" className={quiet} aria-label={`Remove voice ${n + 1}`} onClick={() => edit({ voices: form.voices.filter((_, k) => k !== n) })}><X className="h-4 w-4" /></button>
        </div>))}
      {form.voices.length > 0 && (
        <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={form.voices_agreed} onChange={(e) => edit({ voices_agreed: e.target.checked })} />
          <span>Each voice is mine, or its owner agreed to this use.</span></label>)}
    </div>
  );
}

/** Where the bible of each project is kept: this browser only. */
function loadBibles(): StoredBibles {
  try { return readStoredBibles(window.localStorage.getItem(STORAGE_KEY)); } catch { return { current: "", projects: {} }; }
}

export default function SingleTakePage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [director, setDirector] = useState(false);
  const [warnings, setWarnings] = useState<Partial<Record<TakeProvider, string | null>>>({});
  const [takes, setTakes] = useState<Take[]>([]);
  const [form, setForm] = useState<TakeInputs>(EMPTY);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Guards the paid button against a double click before React re-renders.
  const lock = useRef(false);
  // A price that comes back after an edit is for another take: it is dropped.
  const edits = useRef(0);
  const [stage, setStage] = useState<"bible" | "review">("bible");
  const [bibleStep, setBibleStep] = useState(0);
  const [stored, setStored] = useState<StoredBibles | null>(null);
  const [newProject, setNewProject] = useState("");
  useEffect(() => { setStored(loadBibles()); }, []);
  const bible: Bible = (stored && stored.projects[stored.current]) || EMPTY_BIBLE;

  const act = useCallback(async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { lock.current = false; setBusy(false); }
  }, []);

  const loadList = useCallback(async () => {
    const list = await call<{ enabled: boolean; director?: boolean; provider_warnings?: Partial<Record<TakeProvider, string | null>>; takes: Take[] }>();
    setEnabled(list.enabled);
    setDirector(!!list.director);
    setWarnings(list.provider_warnings ?? {});
    setTakes(list.takes);
  }, []);
  useEffect(() => { void act(loadList); }, [act, loadList]);

  const replace = useCallback((take: Take) => setTakes((all) => (all.some((t) => t.id === take.id) ? all.map((t) => (t.id === take.id ? take : t)) : [take, ...all])), []);

  const openId = takes.find(isOpen)?.id;
  useEffect(() => {
    if (!openId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const { take } = await call<{ take: Take }>({ action: "poll", id: openId });
        if (!stopped) replace(take);
      } catch { /* asked again at the next tick */ }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [openId, replace]);

  const edit = (patch: Partial<TakeInputs> | ((now: TakeInputs) => Partial<TakeInputs>)) => {
    setForm((f) => ({ ...f, ...(typeof patch === "function" ? patch(f) : patch) }));
    edits.current++;
    setQuote(null); // the price on screen must match what will be sent
  };

  const saveBibles = (next: StoredBibles) => {
    setStored(next);
    try { window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { setError("This browser could not keep the bible (storage full or blocked)."); }
  };
  /** The bible changes the images sent: like any edit, it drops the price on screen. */
  const changeBible = (next: Bible) => {
    const project = stored?.current || "My project";
    saveBibles({ current: project, projects: { ...stored?.projects, [project]: { ...next, project } } });
    edits.current++;
    setQuote(null);
  };
  const skipShot = (shotId: string, skip: boolean) => changeBible({
    ...bible, entries: bible.entries.map((e) => ({ ...e, shots: e.shots.map((s) => (s.id === shotId ? { ...s, ...(skip ? { skip: true } : { skip: undefined }) } : s)) })),
  });
  const fixReference = (w: BibleWarning) => {
    if (w.fix.action === "link") { edit((now) => ({ script: linkMention(now.script, w.fix.name) })); return; }
    if (!findEntry(bible, w.fix.name)) changeBible({ ...bible, entries: [...bible.entries, newEntry(w.fix.kind, w.fix.name)] });
    const existing = findEntry(bible, w.fix.name);
    setBibleStep(stepOfKind(existing?.kind ?? w.fix.kind));
    setStage("bible");
    // Once the slide is in, bring the entry to fill into view.
    setTimeout(() => document.getElementById(entryAnchor(w.fix.name))?.scrollIntoView({ behavior: "smooth", block: "start" }), 500);
  };
  const upload = async (file: File): Promise<string | null> => {
    let url: string | null = null;
    await act(async () => { url = await send(file); });
    return url;
  };

  // What the take sends: the images of the bible that the scene and the script call, then the other images.
  const calls = `${form.scene}\n${form.offscreen}\n${form.script}`;
  const bibleImages = useMemo(() => sentImages(bible, calls), [bible, calls]);
  const take: TakeInputs = useMemo(() => (form.mode === "references"
    ? { ...form, images: [...bibleImages.map(({ url, note, name }) => ({ url, note, name })), ...form.images] }
    : form), [form, bibleImages]);
  const referenceWarnings = useMemo(() => bibleWarnings(bible, form.script, characters(form)), [bible, form]);

  const pay = () => quote && act(async () => {
    // Refresh even on error: a doubtful send must show up in the list.
    try {
      const { take } = await call<{ take: Take }>({ action: "start", ...quote.inputs, id: quote.id, confirm_cents: quote.cents });
      replace(take);
    } catch (e) {
      await loadList().catch(() => {});
      throw e;
    } finally { setQuote(null); }
  });

  if (enabled === null) return <p className="text-sm text-muted-foreground">{error ?? "Loading…"}</p>;
  if (!enabled) return <p className="text-sm text-muted-foreground">Single take is switched off (SINGLE_TAKE_ENABLED).</p>;

  const filled = (refs: TakeReference[]) => refs.every((r) => r.url.trim() && r.note.trim());
  const source = {
    image: !!form.image_url.trim(),
    extend: !!form.video_url.trim(),
    references: take.images.length + form.videos.length > 0 && take.images.length <= MAX_IMAGES && filled(take.images) && filled(form.videos)
      && form.voices.every((v) => v.name.trim()) && (form.voices.length === 0 || form.voices_agreed),
  }[form.mode];
  const warning = warnings[form.provider];
  const complete = source && !!form.scene.trim() && !!form.script.trim();
  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold"><Clapperboard className="h-6 w-6" /> Single take</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          One continuous shot, with its dialogue and no cut. Use a fictional character, or someone who agreed to it, and label the video as AI-generated if you publish it.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Stages" className="flex gap-2">
          {([["bible", "1. Reference bible"], ["review", "2. Script, review and price"]] as const).map(([key, title]) => (
            <button key={key} type="button" aria-current={stage === key ? "page" : undefined} onClick={() => { setStage(key); window.scrollTo({ top: 0 }); }}
              className={`rounded-md border px-3 py-1.5 text-sm ${stage === key ? "border-primary bg-primary/10 font-medium" : "border-border text-muted-foreground"}`}>{title}</button>))}
        </nav>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <BookImage className="h-4 w-4" aria-hidden="true" />
          <label className="flex items-center gap-2"><span>Project</span>
            <select className={`${input} w-44`} value={stored?.current ?? ""} onChange={(e) => { if (stored) { saveBibles({ ...stored, current: e.target.value }); edits.current++; setQuote(null); } }}>
              {stored && !stored.current && <option value="">My project</option>}
              {Object.keys(stored?.projects ?? {}).map((p) => <option key={p} value={p}>{p}</option>)}
            </select></label>
          <form className="flex items-center gap-1" onSubmit={(e) => {
            e.preventDefault();
            const name = newProject.trim().slice(0, 80);
            if (!name || !stored) return;
            saveBibles({ current: name, projects: { [name]: { project: name, entries: [] }, ...stored.projects } });
            setNewProject(""); setBibleStep(0); setStage("bible"); edits.current++; setQuote(null);
          }}>
            <input className={`${input} w-40`} placeholder="New project" aria-label="Name of a new project" value={newProject} onChange={(e) => setNewProject(e.target.value)} maxLength={80} />
            <button type="submit" className={quiet} disabled={!newProject.trim()}>Create</button>
          </form>
        </div>
      </div>
      <p className="-mt-3 text-xs text-muted-foreground">The bible is kept in this browser only, one per project.</p>

      {warning && <p role="alert" className={`${alertBox} border-amber-500/40 bg-amber-500/10`}>{warning}</p>}
      {error && <p role="alert" className={`${alertBox} border-red-500/40 bg-red-500/10`}>{error}</p>}

      {stage === "bible" && (
        <ReferenceWizard bible={bible} onChange={changeBible} step={bibleStep} onStep={setBibleStep} busy={busy} upload={upload}
          voiceCount={form.voices.length} voices={<Voices form={form} edit={edit} act={act} busy={busy} />}
          onDone={() => { setStage("review"); window.scrollTo({ top: 0, behavior: "smooth" }); }} />)}

      <section className={`grid gap-4 rounded-lg border border-border bg-card p-5 ${stage === "bible" ? "hidden" : ""}`}>
        <fieldset className="grid gap-2 text-sm"><legend className="mb-2 font-medium">Start from</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {MODES.map(([mode, title, help]) => (
              <label key={mode} className={`grid cursor-pointer gap-1 rounded-md border p-3 ${form.mode === mode ? "border-primary bg-primary/10" : "border-border"}`}>
                <span className="flex items-center gap-2 font-medium"><input type="radio" name="mode" checked={form.mode === mode} onChange={() => edit(mode === "extend" ? { mode, provider: "muapi" } : { mode })} />{title}</span>
                <span className="text-xs text-muted-foreground">{help}</span>
              </label>))}
          </div>
        </fieldset>

        <fieldset className="grid gap-2 text-sm"><legend className="mb-2 font-medium">Made by</legend>
          <div className="flex flex-wrap gap-4">
            {Object.entries(TAKE_PROVIDERS).map(([key, name]) => (
              <label key={key} className="flex items-center gap-2">
                <input type="radio" name="provider" checked={form.provider === key} disabled={key === "metaso" && form.mode === "extend"} onChange={() => edit({ provider: key as TakeProvider })} />{name}</label>))}
          </div>
          <p className="text-xs text-muted-foreground">{form.mode === "extend"
            ? "Only MuAPI can continue a video."
            : "The same HappyWan model. Metaso costs about half, paid with its own credits; your files go to its servers in China."}</p>
        </fieldset>

        {form.mode === "image" && (
          <div className="grid gap-1 text-sm"><label htmlFor="image" className="font-medium">Start image: the exact first frame</label>
            <div className="flex items-center gap-2">
              <input id="image" className={`${input} flex-1`} placeholder="https://…" value={form.image_url} onChange={(e) => edit({ image_url: e.target.value })} />
              <FileButton label="Upload the start image" accept={IMAGE_TYPES} disabled={busy} onFile={(f) => act(async () => edit({ image_url: await send(f) }))} />
            </div>
            <Preview url={form.image_url} />
          </div>
        )}

        {form.mode === "extend" && (
          <div className="grid gap-1 text-sm"><label htmlFor="video" className="font-medium">Video to continue</label>
            <div className="flex items-center gap-2">
              <input id="video" className={`${input} flex-1`} placeholder="https://…" value={form.video_url} onChange={(e) => edit({ video_url: e.target.value })} />
              <FileButton label="Upload the video to continue" accept={VIDEO_TYPES} disabled={busy} onFile={(f) => act(async () => edit({ video_url: await send(f) }))} />
            </div>
            <p className="text-xs text-muted-foreground">Or press &quot;Continue this take&quot; under one of your takes. The voices come from the video: recordings cannot be added here.</p>
          </div>
        )}

        {form.mode === "references" && (<>
          <References title="Other images, not in the bible (optional)" hint="VINCENT: his face, hair and navy suit" items={form.images} blank={{ url: "", note: "" }} max={MAX_IMAGES} accept={IMAGE_TYPES} disabled={busy}
            onChange={(images) => edit({ images })} onFile={(f) => act(async () => { const url = await send(f); edit((now) => ({ images: [...now.images, { url, note: "" }] })); })} />
          <References title="Reference videos (optional)" hint="the slow camera movement" items={form.videos} blank={{ url: "", note: "", seconds: 0 }} max={MAX_VIDEOS} accept={VIDEO_TYPES} disabled={busy}
            onChange={(videos) => edit({ videos })} onFile={(f) => act(async () => { const url = await send(f); edit((now) => ({ videos: [...now.videos, { url, note: "", seconds: 0 }] })); })} />

          <Voices form={form} edit={edit} act={act} busy={busy} />
        </>)}

        <label className="grid gap-1 text-sm"><span className="font-medium">Who and where, in English</span>
          <textarea className={input} rows={6} maxLength={MAX_SCENE} value={form.scene} onChange={(e) => edit({ scene: e.target.value })}
            placeholder="VINCENT, an airport security manager in a dark navy suit with a deep, calm voice, sits behind his desk at night." /></label>
        <label className="grid gap-1 text-sm"><span className="font-medium">Person off camera (optional)</span>
          <textarea className={input} rows={3} maxLength={MAX_OFFSCREEN} value={form.offscreen} onChange={(e) => edit({ offscreen: e.target.value })}
            placeholder="THEO, his 19-year-old son, a light, higher, hesitant voice" /></label>
        <div className="grid gap-1 text-sm"><span className="font-medium">Script: one line per moment, spoken words in quotation marks. Type @ to call a reference of the bible.</span>
          <ScriptEditor label="Script" value={form.script} entries={bible.entries} placeholder={SCRIPT_EXAMPLE}
            onChange={(script) => edit({ script: script.slice(0, MAX_SCRIPT) })} />
          <span className={`text-xs ${form.script.length > MAX_SCRIPT * 0.95 ? "text-amber-400" : "text-muted-foreground"}`}>{form.script.length} / {MAX_SCRIPT}</span></div>
        <BibleCheck warnings={referenceWarnings} images={bibleImages} otherImages={form.mode === "references" ? form.images.length : 0} max={MAX_IMAGES}
          active={form.mode === "references"} onFix={fixReference} onSkip={skipShot} />
        <SkippedShots bible={bible} onSkip={skipShot} />
        <DirectorNotes form={take} onFix={edit} />
        {director && <DirectorPanel form={take} busy={busy} ask={(body) => call(body)} onUse={(script) => edit({ script })} />}
        <div className={`grid gap-4 sm:grid-cols-2 ${form.mode === "references" ? "lg:grid-cols-5" : "lg:grid-cols-4"}`}>
          <label className="grid gap-1 text-sm"><span className="font-medium">Camera</span>
            <select className={input} value={form.camera} onChange={(e) => edit({ camera: e.target.value as TakeInputs["camera"] })}>
              {Object.entries(CAMERAS).map(([key, c]) => <option key={key} value={key}>{c.label}</option>)}</select></label>
          <label className="grid gap-1 text-sm"><span className="font-medium">Spoken language</span>
            <select className={input} value={form.language} onChange={(e) => edit({ language: e.target.value as TakeInputs["language"] })}>
              {Object.entries(LANGUAGES).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
          <label className="grid gap-1 text-sm"><span className="font-medium">{form.mode === "extend" ? "Added length" : "Length"}</span>
            <select className={input} value={form.seconds} onChange={(e) => edit({ seconds: Number(e.target.value) })}>
              {TAKE_SECONDS.map((s) => <option key={s} value={s}>{s} seconds</option>)}</select></label>
          <label className="grid gap-1 text-sm"><span className="font-medium">Resolution</span>
            <select className={input} value={form.resolution} onChange={(e) => edit({ resolution: e.target.value as TakeInputs["resolution"] })}>
              {TAKE_RESOLUTIONS.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>
          {form.mode === "references" && <label className="grid gap-1 text-sm"><span className="font-medium">Format</span>
            <select className={input} value={form.aspect} onChange={(e) => edit({ aspect: e.target.value as TakeInputs["aspect"] })}>
              {TAKE_ASPECTS.map((r) => <option key={r} value={r}>{r}</option>)}</select></label>}
        </div>
        <button className={`${button} w-fit`} disabled={busy || !complete} onClick={() => act(async () => {
          setQuote(null);
          const version = edits.current;
          const inputs = await withVideoLengths(take);
          const price = await call<Omit<Quote, "id" | "inputs">>({ action: "quote", ...inputs });
          if (version === edits.current) setQuote({ ...price, inputs, id: crypto.randomUUID() });
        })}>{busy ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Working" /> : "Get the price (free)"}</button>

        {quote && (
          <div className="grid gap-3 border-t border-border pt-4 text-sm">
            <p className="font-medium">{form.mode === "extend" ? "+" : ""}{form.seconds} s in {form.resolution} at {TAKE_PROVIDERS[form.provider]}: {quoteIsMaximum(quote) ? "up to " : ""}{usd(quote.cents)}{quote.credits !== undefined && ` (${quote.credits} credits)`}</p>
            {quote.warnings.map((w) => <p key={w} className={`${alertBox} border-amber-500/40 bg-amber-500/10`}>{w}</p>)}
            <TakeReview inputs={quote.inputs} prompt={quote.prompt} />
            {!quote.within_cap ? <p>Above the {usd(quote.max_cents)} cap: choose a shorter take or 480p.</p>
              : openId ? <p>A take is already being made: wait for it to finish.</p>
              : <button className={`${button} w-fit`} disabled={busy || !!warning} onClick={() => void pay()}>Pay {quoteIsMaximum(quote) ? "up to " : ""}{usd(quote.cents)} and make the take</button>}
          </div>
        )}
      </section>

      {takes.length > 0 && (
        <section className="grid gap-4"><h2 className="text-lg font-semibold">Your takes</h2>
          {takes.map((t) => (
            <article key={t.id} className="grid gap-2 rounded-lg border border-border bg-card p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-2"><span className="font-medium">{STATUS[t.status]}</span>
                  <span className="text-muted-foreground">{t.inputs.mode === "extend" ? "+" : ""}{t.seconds} s · {t.resolution} · {TAKE_PROVIDERS[t.inputs.provider ?? "muapi"]} · {usd(t.billed_cents ?? t.cents)} · {new Date(t.created_at).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })}</span>
                  {isOpen(t) && <Loader2 className="h-4 w-4 animate-spin" aria-label="In progress" />}</p>
                <div className="flex flex-wrap gap-2">
                  {t.status === "uncertain" && t.can_check && (
                    <button className={quiet} disabled={busy} onClick={() => act(async () => replace((await call<{ take: Take }>({ action: "poll", id: t.id })).take))}>Check again (free)</button>)}
                  {t.status === "uncertain" && (
                    <button className={quiet} disabled={busy} onClick={() => {
                      if (window.confirm("This take may have been billed. Have you looked at the provider's dashboard? Once closed, its video can no longer be fetched here.")) {
                        void act(async () => replace((await call<{ take: Take }>({ action: "close", id: t.id })).take));
                      }
                    }}>Checked: close it</button>)}
                  {t.video_url && (
                    <button className={quiet} disabled={busy} onClick={() => {
                      edit({ provider: "muapi", mode: "extend", video_url: t.video_url!, scene: t.inputs.scene, offscreen: t.inputs.offscreen, language: t.inputs.language, resolution: t.resolution as TakeInputs["resolution"], script: "" });
                      setStage("review");
                      window.scrollTo({ top: 0, behavior: "smooth" });
                    }}>Continue this take</button>)}
                  <button className={quiet} disabled={busy} onClick={() => {
                    // The images of the bible come back through the script's calls: only the others are copied.
                    edit({ ...t.inputs, provider: t.inputs.provider ?? "muapi", images: t.inputs.images.filter((im) => !im.name || !findEntry(bible, im.name)) });
                    setStage("review");
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}>Use these settings</button>
                </div>
              </div>
              {isOpen(t) && <p className="text-muted-foreground">It takes a few minutes. You can leave this page and come back.</p>}
              {t.billed_cents !== null && t.billed_cents !== t.cents && <p className="text-amber-400">Confirmed at {usd(t.cents)}, billed {usd(t.billed_cents)} by the provider.</p>}
              {t.error && <p className={t.status === "uncertain" ? "text-amber-400" : "text-red-400"}>{t.error}</p>}
              {t.video_url && <><video className="w-full rounded-md" src={t.video_url} controls preload="metadata" />
                <a className="w-fit underline" href={t.video_url} target="_blank" rel="noreferrer">Open the file</a></>}
            </article>
          ))}
        </section>
      )}
    </div>
  );
}
