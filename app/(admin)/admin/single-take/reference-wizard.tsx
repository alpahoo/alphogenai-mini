"use client";

import { useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, Clapperboard, ImagePlus, Plus, Trash2, Upload, X } from "lucide-react";
import { MAX_NOTE } from "@/lib/single-take";
import {
  BIBLE_STEPS, KIND_LABEL, bibleProgress, findEntry, fold, newEntry, newId, shotsWithImage, tagName,
  type Bible, type BibleEntry, type BibleShot, type BibleWarning, type RefKind, type SentImage,
} from "@/lib/single-take-library";

const quiet = "rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50";
const input = "w-full min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm";
const button = "rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50";
const IMAGE_TYPES = "image/png,image/jpeg,image/webp";

/** A bouncy spring: the slide overshoots a little, then settles. */
const BOUNCE = { type: "spring", stiffness: 320, damping: 16, mass: 0.9 } as const;

/** The id of an entry's card, to bring it into view from a warning of the review. */
export const entryAnchor = (name: string) => `bible-entry-${fold(name)}`;

export function stepOfKind(kind: RefKind): number {
  return BIBLE_STEPS.findIndex((s) => s.kind === kind);
}

/** The steps of the bible, as slides. Nothing is required: every step can be skipped. */
export function ReferenceWizard({ bible, onChange, step, onStep, onDone, upload, busy, voices, voiceCount }: {
  bible: Bible; onChange: (bible: Bible) => void;
  step: number; onStep: (step: number) => void; onDone: () => void;
  upload: (file: File) => Promise<string | null>; busy: boolean;
  /** The voices field of the page: the voices belong to the take, not to the bible. */
  voices: ReactNode; voiceCount: number;
}) {
  const reduce = useReducedMotion();
  const [direction, setDirection] = useState(1);
  const top = useRef<HTMLElement>(null);
  const go = (n: number) => {
    setDirection(n >= step ? 1 : -1);
    onStep(Math.max(0, Math.min(BIBLE_STEPS.length - 1, n)));
    // The next slide starts at its top, not where the button was.
    if (top.current && top.current.getBoundingClientRect().top < 0) top.current.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  };
  const s = BIBLE_STEPS[step];
  const last = step === BIBLE_STEPS.length - 1;
  const { filled, total } = bibleProgress(bible);
  const done = (k: (typeof BIBLE_STEPS)[number]["kind"]) => (k === "voices" ? voiceCount > 0 : bible.entries.some((e) => e.kind === k && shotsWithImage(e).length > 0));

  return (
    <section ref={top} className="grid scroll-mt-4 gap-4" aria-label="Reference bible">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Steps of the bible" className="flex flex-wrap gap-2">
          {BIBLE_STEPS.map((x, n) => (
            <button key={x.kind} type="button" aria-current={n === step ? "step" : undefined} onClick={() => go(n)}
              className={`flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-sm ${n === step ? "border-primary bg-primary/10 font-medium" : "border-border text-muted-foreground"}`}>
              <motion.span layout animate={n === step && !reduce ? { scale: [1, 1.25, 1] } : { scale: 1 }} transition={{ duration: 0.4 }}
                className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${done(x.kind) || n === step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>
                {done(x.kind) ? <Check className="h-3.5 w-3.5" aria-label="started" /> : n + 1}</motion.span>{x.short}
            </button>))}
        </nav>
        {total > 0 && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span>Bible</span>
            <div className="h-2 w-32 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={filled} aria-label="Images in the bible">
              <motion.div className="h-2 rounded-full bg-primary" initial={false} animate={{ width: `${Math.round((100 * filled) / total)}%` }} transition={reduce ? { duration: 0 } : BOUNCE} />
            </div>
            <span className="font-medium text-foreground">{filled} / {total} images</span>
          </div>)}
      </div>

      <div className="relative overflow-hidden">
        <AnimatePresence mode="wait" initial={false} custom={direction}>
          <motion.div key={s.kind} custom={direction}
            initial={reduce ? false : { x: 90 * direction, opacity: 0, scale: 0.97 }}
            animate={{ x: 0, opacity: 1, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { x: -90 * direction, opacity: 0, scale: 0.97, transition: { duration: 0.15 } }}
            transition={reduce ? { duration: 0 } : BOUNCE}
            className="grid gap-6 rounded-xl border border-border bg-card p-5 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <div className="grid content-start gap-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-primary">Step {step + 1} of {BIBLE_STEPS.length} · recommended, not required</p>
              <h2 className="text-2xl font-bold leading-tight">{s.title}</h2>
              <p className="text-sm text-muted-foreground">{s.why}</p>
              <motion.div initial={reduce ? false : { y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={reduce ? { duration: 0 } : { ...BOUNCE, delay: 0.12 }}
                className="flex gap-3 rounded-lg border border-sky-500/40 bg-sky-500/10 p-3 text-sm">
                <Clapperboard className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
                <p><b>From the shoot: </b>{s.lesson}</p>
              </motion.div>
              <ul className="list-disc pl-5 text-sm leading-relaxed">{s.checks.map((c) => <li key={c}>{c}</li>)}</ul>
            </div>
            <div className="grid min-w-0 content-start gap-4">
              {s.kind === "voices" ? voices : <KindStep kind={s.kind} example={s.example} noteExample={s.noteExample} bible={bible} onChange={onChange} upload={upload} busy={busy} />}
            </div>
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={quiet} disabled={step === 0} onClick={() => go(step - 1)}>Back</button>
        <div className="flex flex-wrap items-center gap-3">
          {!last && <button type="button" className="text-sm text-muted-foreground underline" onClick={() => go(step + 1)}>Skip this step</button>}
          <motion.button type="button" className={button} whileHover={reduce ? undefined : { y: -2 }} whileTap={reduce ? undefined : { scale: 0.95 }}
            onClick={() => (last ? onDone() : go(step + 1))}>{last ? "Write the script and review" : "Next step"}</motion.button>
        </div>
      </div>
    </section>
  );
}

function KindStep({ kind, example, noteExample, bible, onChange, upload, busy }: {
  kind: RefKind; example: string; noteExample: string; bible: Bible; onChange: (b: Bible) => void;
  upload: (file: File) => Promise<string | null>; busy: boolean;
}) {
  const [name, setName] = useState("");
  const entries = bible.entries.filter((e) => e.kind === kind);
  const setEntry = (id: string, patch: Partial<BibleEntry>) => onChange({ ...bible, entries: bible.entries.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
  const tag = tagName(name);
  const taken = !!tag && !!findEntry(bible, tag);
  const add = () => {
    if (!tag || taken) return;
    onChange({ ...bible, entries: [...bible.entries, newEntry(kind, tag)] });
    setName("");
  };
  return (<>
    {entries.map((e) => (
      <EntryCard key={e.id} entry={e} noteExample={noteExample} busy={busy} upload={upload} bible={bible}
        onChange={(patch) => setEntry(e.id, patch)} onRemove={() => {
          if (!shotsWithImage(e).length || window.confirm(`Remove ${e.name} and its images from the bible?`)) onChange({ ...bible, entries: bible.entries.filter((x) => x.id !== e.id) });
        }} />))}
    <form className="flex flex-wrap items-end gap-2 rounded-lg border border-dashed border-border p-3 text-sm" onSubmit={(ev) => { ev.preventDefault(); add(); }}>
      <label className="grid min-w-0 flex-1 basis-56 gap-1"><span className="font-medium">{entries.length ? `Another ${KIND_LABEL[kind]}` : `Add a ${KIND_LABEL[kind]}`}</span>
        <input className={input} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder={`Its name in the script, for example ${example}`} /></label>
      <button type="submit" className={`${quiet} flex items-center gap-1`} disabled={!tag || taken}><Plus className="h-4 w-4" /> Add</button>
      {taken ? <p className="basis-full text-xs text-amber-400">{tag} is already in the bible.</p>
        : tag ? <p className="basis-full text-xs text-muted-foreground">The script will call it <code>@{tag}</code>{kind === "character" ? `, or simply ${tag.toUpperCase()} in capitals` : ""}.</p> : null}
    </form>
  </>);
}

function EntryCard({ entry, bible, noteExample, upload, busy, onChange, onRemove }: {
  entry: BibleEntry; bible: Bible; noteExample: string; upload: (file: File) => Promise<string | null>; busy: boolean;
  onChange: (patch: Partial<BibleEntry>) => void; onRemove: () => void;
}) {
  const [label, setLabel] = useState("");
  const setShot = (id: string, patch: Partial<BibleShot>) => onChange({ shots: entry.shots.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const rename = (value: string) => {
    const tag = tagName(value);
    if (tag && (!findEntry(bible, tag) || findEntry(bible, tag)!.id === entry.id)) onChange({ name: tag });
  };
  return (
    <div id={entryAnchor(entry.name)} className="grid scroll-mt-24 gap-3 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className={`${input} w-48 flex-none font-semibold`} aria-label={`Name of ${entry.name}`} defaultValue={entry.name} key={entry.name} maxLength={40}
          onBlur={(e) => rename(e.target.value)} />
        <code className="text-xs text-primary">@{entry.name}</code>
        <span className="text-xs text-muted-foreground">{shotsWithImage(entry).length} image{shotsWithImage(entry).length === 1 ? "" : "s"}</span>
        <button type="button" className={`${quiet} ml-auto`} aria-label={`Remove ${entry.name}`} onClick={onRemove}><Trash2 className="h-4 w-4" /></button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {entry.shots.map((s) => (
          <ShotCard key={s.id} entry={entry} shot={s} noteExample={noteExample} busy={busy}
            onChange={(patch) => setShot(s.id, patch)} onRemove={() => onChange({ shots: entry.shots.filter((x) => x.id !== s.id) })}
            onUpload={async (file) => { const url = await upload(file); if (url) setShot(s.id, { url }); }} />))}
      </div>
      <form className="flex flex-wrap items-center gap-2 text-sm" onSubmit={(e) => {
        e.preventDefault();
        if (!label.trim()) return;
        onChange({ shots: [...entry.shots, { id: newId(), label: label.trim().slice(0, 40), url: "", note: "" }] });
        setLabel("");
      }}>
        <input className={`${input} max-w-64`} maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} aria-label={`Another image of ${entry.name}`} placeholder="Another image: back, close-up…" />
        <button type="submit" className={`${quiet} flex items-center gap-1`} disabled={!label.trim()}><ImagePlus className="h-4 w-4" /> Add</button>
      </form>
    </div>
  );
}

function ShotCard({ entry, shot, noteExample, busy, onChange, onRemove, onUpload }: {
  entry: BibleEntry; shot: BibleShot; noteExample: string; busy: boolean;
  onChange: (patch: Partial<BibleShot>) => void; onRemove: () => void; onUpload: (file: File) => Promise<void>;
}) {
  const reduce = useReducedMotion();
  // While an address is being typed, the field stays: the image shows once it is left.
  const [typing, setTyping] = useState(false);
  const name = `${entry.name}, ${shot.label}`;
  const hasImage = shot.url.trim().startsWith("https://") && !typing;
  return (
    <div className={`grid content-start gap-2 rounded-md border p-2 text-sm ${hasImage ? "border-primary/50 bg-primary/5" : "border-dashed border-border"}`}>
      <div className="flex items-center justify-between gap-2"><span className="font-medium">{shot.label}</span>
        <button type="button" className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label={`Remove the box ${name}`} onClick={onRemove}><X className="h-4 w-4" /></button></div>
      {hasImage ? (
        <motion.div initial={reduce ? false : { scale: 0.7, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={reduce ? { duration: 0 } : BOUNCE} className="relative">
          {/* eslint-disable-next-line @next/next/no-img-element -- any public address, only previewed here */}
          <img src={shot.url} alt={name} className="aspect-square w-full rounded-md bg-muted object-cover" />
          <button type="button" className="absolute right-1 top-1 rounded bg-background/80 px-2 py-0.5 text-xs" onClick={() => onChange({ url: "" })}>Change</button>
        </motion.div>
      ) : (
        <div className="grid gap-2">
          <label className={`${quiet} flex cursor-pointer items-center justify-center gap-1 py-6 focus-within:ring-2 focus-within:ring-primary`}><Upload className="h-4 w-4" /> Upload
            <input type="file" accept={IMAGE_TYPES} className="sr-only" aria-label={`Upload: ${name}`} disabled={busy}
              onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void onUpload(file); }} /></label>
          <input className={input} placeholder="or paste https://…" aria-label={`${name}: address`} value={shot.url} onChange={(e) => onChange({ url: e.target.value.trim() })}
            onFocus={() => setTyping(true)} onBlur={() => setTyping(false)} onPaste={() => setTimeout(() => setTyping(false), 0)} />
        </div>
      )}
      <textarea className={input} rows={3} maxLength={MAX_NOTE} aria-label={`${name}: what to take from it`} value={shot.note}
        placeholder={`What to take from it, in English: ${noteExample}`} onChange={(e) => onChange({ note: e.target.value })} />
    </div>
  );
}

/**
 * In the review: what the script calls without a reference, and the images that will be sent.
 * Advice only, except above the model's limit of images.
 */
export function BibleCheck({ warnings, images, otherImages, max, active, onFix, onSkip }: {
  warnings: BibleWarning[]; images: SentImage[]; otherImages: number; max: number;
  /** False when the mode sends no reference image (one start image, or a video to continue). */
  active: boolean;
  onFix: (w: BibleWarning) => void; onSkip: (shotId: string, skip: boolean) => void;
}) {
  const reduce = useReducedMotion();
  const count = images.length + otherImages;
  return (
    <div className="grid gap-3 rounded-md border border-border p-3 text-sm">
      <span className="font-medium">References called by the script</span>
      {!active && images.length > 0 && (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2">In this mode the model takes no reference image: the bible is a memo here. Start from &quot;References and voices&quot; to send these images.</p>)}
      {images.length === 0
        ? <p className="text-muted-foreground">None yet. Type <code>@</code> in the script to call a reference of the bible; a character is also called by its name in capitals.</p>
        : (
          <ul className="flex flex-wrap gap-2">
            {images.map((im, n) => (
              <li key={im.shotId} className="flex items-center gap-2 rounded-md border border-border py-1 pl-1 pr-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- previewed only */}
                <img src={im.url} alt="" className="h-9 w-9 rounded object-cover" />
                <span>{active && <b>Image{n + 1} </b>}{im.name}, {im.label.toLowerCase()}</span>
                <button type="button" className="rounded p-1 text-muted-foreground hover:text-foreground" aria-label={`Do not send ${im.name}, ${im.label}`} onClick={() => onSkip(im.shotId, true)}><X className="h-3.5 w-3.5" /></button>
              </li>))}
          </ul>)}
      {active && count > max && <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2">{count} images: the model takes {max} at most. Remove some with ✕ above, or call fewer references.</p>}
      {active && count > 3 && count <= max && <p className="text-muted-foreground">{count} images sent. The take judged perfect had 3: check that each one is sharp, with one face at most.</p>}
      {warnings.length > 0 && (
        <ul className="grid gap-2">
          <AnimatePresence initial={false}>
            {warnings.map((w) => (
              <motion.li key={w.id} initial={reduce ? false : { x: 30, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ opacity: 0 }} transition={reduce ? { duration: 0 } : BOUNCE}
                className={`flex flex-wrap items-start justify-between gap-2 rounded-md border px-3 py-2 ${w.level === "link" ? "border-sky-500/40 bg-sky-500/10" : "border-amber-500/40 bg-amber-500/10"}`}>
                <span className="min-w-0 flex-1">{w.text}</span>
                <button type="button" className={quiet} onClick={() => onFix(w)}>{w.fix.label}</button>
              </motion.li>))}
          </AnimatePresence>
        </ul>)}
    </div>
  );
}

/** Images left out of this take, to bring back. */
export function SkippedShots({ bible, onSkip }: { bible: Bible; onSkip: (shotId: string, skip: boolean) => void }) {
  const skipped = bible.entries.flatMap((e) => e.shots.filter((s) => s.skip && s.url.trim()).map((s) => ({ e, s })));
  if (!skipped.length) return null;
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">Left out of this take:
      {skipped.map(({ e, s }) => <button key={s.id} type="button" className={quiet} onClick={() => onSkip(s.id, false)}>{e.name}, {s.label.toLowerCase()} ↺</button>)}
    </p>
  );
}
