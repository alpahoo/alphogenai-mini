"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { ProgressCard, Player, useNow } from "@/components/tool-frame/stage";
import { heardMoments, timesHint, useHeard, type Spoken } from "@/components/tool-frame/heard";
import { personTone, ScriptTimeline, Takes, type Moment, type TakeTile } from "@/components/tool-frame/strip";
import { Button, Note, Reason, Segmented, ToolFrame } from "@/components/tool-frame/tool-frame";
import { estimatedPercent, usd, usualTakeSeconds } from "@/lib/renders";
import { MAX_SCRIPT, TAKE_PROVIDERS, type TakeInputs, type TakeProvider } from "@/lib/single-take";
import { VoiceFix } from "@/components/voice-fix/voice-fix";
import { VOICE_LANGUAGES } from "@/lib/voice-fix";
import { characters, directorNotes, fold, scriptMoments, spokenBy } from "@/lib/single-take-director";
import { DirectorNotes, DirectorPanel, TakeReview } from "./director";
import { SCRIPT_EXAMPLE, TakeOptions, TakeSettings, type Edit } from "./settings";
import { call, isOpen, missingInput, quoteIsMaximum, withVideoLengths, type Quote, type Take } from "./shared";

const POLL_MS = 15_000;
const EMPTY: TakeInputs = {
  provider: "muapi", mode: "image", image_url: "", images: [], videos: [], voices: [], voices_agreed: false, video_url: "", video_seconds: 0, aspect: "16:9",
  scene: "", offscreen: "", script: "", camera: "push_in", language: "fr", seconds: 15, resolution: "480p",
};
const STATUS: Record<Take["status"], string> = {
  submitting: "Envoi", processing: "En cours", ready: "Prête", failed: "Pas faite", uncertain: "À vérifier",
};
type View = "sources" | "script" | "review" | "take";

const factsOf = (t: Take) => `${t.inputs.mode === "extend" ? "+" : ""}${t.seconds} s · ${t.resolution} · ${TAKE_PROVIDERS[t.inputs.provider ?? "muapi"]} · ${usd(t.billed_cents ?? t.cents)}`;
const dateOf = (t: Take) => new Date(t.created_at).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const percentOf = (t: Take, now: number) => estimatedPercent(now - Date.parse(t.created_at), usualTakeSeconds(t.seconds, t.resolution));

function momentsOf(inputs: TakeInputs): { planned: Moment[]; spoken: (Spoken & { role: string })[] } {
  const moments = scriptMoments(inputs.script, characters(inputs));
  const people = [...new Set(moments.flatMap((m) => m.lines.flatMap((l) => (l.speaker ? [fold(l.speaker)] : []))))];
  const toneOf = (speaker: string) => personTone(people.indexOf(fold(speaker)));
  const spoken = spokenBy(inputs.script, characters(inputs)).map(({ role, name, ...l }) => ({
    ...l, role, title: name ?? "?", tone: role.startsWith("?") ? "unclear" as const : toneOf(name!),
  }));
  const planned: Moment[] = moments.map((m) => {
    const speakers = [...new Set(m.lines.map((l) => l.speaker ?? "?"))];
    const unclear = m.lines.some((l) => !l.speaker || l.unclear);
    return {
      from: m.from, to: m.to, title: speakers.join(", ") || "Silence", text: m.lines.map((l) => `« ${l.text} »`).join(" "),
      tone: m.lines.length === 0 ? "silent" : unclear ? "unclear" : toneOf(speakers[0]),
    };
  });
  return { planned, spoken };
}

function Sources({ form }: { form: TakeInputs }) {
  const images = (form.mode === "image" ? [{ url: form.image_url, note: "Première image de la prise" }] : form.mode === "references" ? form.images : []).filter((i) => i.url.startsWith("https://"));
  const videos = (form.mode === "extend" ? [{ url: form.video_url, note: "La suite part de sa dernière image" }] : form.mode === "references" ? form.videos : []).filter((v) => v.url.startsWith("https://"));
  if (images.length + videos.length === 0) {
    return <div className="tf-empty"><strong>Un seul plan, sans coupe, avec son dialogue</strong><span>Choisissez d&apos;abord un point de départ. Il s&apos;affichera ici.</span></div>;
  }
  return (
    <div className={`tf-gallery${images.length + videos.length === 1 ? " is-single" : ""}`}>
      {images.map((im, n) => (
        <figure key={`${im.url}-${n}`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- any public address, only previewed here */}
          <img src={im.url} alt="" />
          {form.mode === "image" ? <figcaption className="tf-muted tf-small">{im.note}</figcaption> : <figcaption className="tf-muted tf-small">Image{n + 1}</figcaption>}
        </figure>))}
      {videos.map((v, n) => <figure key={`${v.url}-${n}`}><video src={v.url} controls preload="metadata" playsInline /><figcaption className="tf-muted tf-small">{form.mode === "extend" ? v.note : `Video${n + 1}`}</figcaption></figure>)}
    </div>
  );
}

function SingleTake() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [director, setDirector] = useState(false);
  const [warnings, setWarnings] = useState<Partial<Record<TakeProvider, string | null>>>({});
  const [takes, setTakes] = useState<Take[]>([]);
  const [form, setForm] = useState<TakeInputs>(EMPTY);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<View>("sources");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  const [at, setAt] = useState(0);
  // « Corriger la voix »: the line first shown, or null when the tool is closed.
  const [fixing, setFixing] = useState<number | null>(null);
  // Guards the paid button against a double click before React re-renders.
  const lock = useRef(false);
  // A price that comes back after an edit is for another take: it is dropped.
  const edits = useRef(0);
  const stage = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);

  const act = useCallback(async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { lock.current = false; setBusy(false); }
  }, []);

  /** On a phone the middle of the page is above the settings: bring it on screen. */
  const show = useCallback((next: View) => { setView(next); setClosing(false); stage.current?.scrollIntoView({ block: "start" }); }, []);
  const select = useCallback((id: string) => { setSelectedId(id); show("take"); }, [show]);

  const loadList = useCallback(async () => {
    const list = await call<{ enabled: boolean; director?: boolean; provider_warnings?: Partial<Record<TakeProvider, string | null>>; takes: Take[] }>();
    setEnabled(list.enabled);
    setDirector(!!list.director);
    setWarnings(list.provider_warnings ?? {});
    setTakes(list.takes);
  }, []);
  useEffect(() => { void act(loadList); }, [act, loadList]);

  // The renders drawer opens the page on one take.
  const asked = useSearchParams().get("prise");
  const known = !!asked && takes.some((t) => t.id === asked);
  useEffect(() => { if (known) select(asked!); }, [asked, known, select]);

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

  const edit: Edit = (patch) => {
    setForm((f) => ({ ...f, ...(typeof patch === "function" ? patch(f) : patch) }));
    edits.current++;
    setQuote(null); // the price on screen must match what will be sent
    if (view === "review") setView("sources");
  };

  const askPrice = () => act(async () => {
    setQuote(null);
    const version = edits.current;
    const inputs = await withVideoLengths(form);
    const price = await call<Omit<Quote, "id" | "inputs">>({ action: "quote", ...inputs });
    if (version !== edits.current) return;
    setQuote({ ...price, inputs, id: crypto.randomUUID() });
    show("review");
  });

  const pay = () => quote && act(async () => {
    // Refresh even on error: a doubtful send must show up in the list.
    try {
      const { take } = await call<{ take: Take }>({ action: "start", ...quote.inputs, id: quote.id, confirm_cents: quote.cents });
      replace(take);
      select(take.id);
    } catch (e) {
      await loadList().catch(() => {});
      setView("sources");
      throw e;
    } finally { setQuote(null); }
  });

  const now = useNow(!!openId);
  const selected = takes.find((t) => t.id === selectedId) ?? null;
  const shownTake = view === "take" ? selected : null;
  const shownInputs = shownTake?.inputs ?? form;
  const script = useMemo(() => momentsOf(shownInputs), [shownInputs]);
  // A continued video starts with the earlier one: its lines are not in this script, so the written times are kept.
  const extended = shownTake?.inputs.mode === "extend";
  const heard = useHeard(shownTake?.video_url, shownTake && !extended ? `/api/admin/single-take?sound=${shownTake.id}` : null, script.spoken);
  const moments = heard.state === "ready" ? heardMoments(script.spoken, heard.lines, heard.seconds) : script.planned;
  const fixes = useMemo(() => directorNotes(form).filter((n) => n.level === "fix").length, [form]);

  // Times found in the video are kept while the corrected one is being listened to again.
  const times = useRef<{ id: string; lines: { from: number; to: number }[]; seconds: number } | null>(null);
  if (shownTake && heard.state === "ready") times.current = { id: shownTake.id, lines: heard.lines, seconds: heard.seconds };
  const heardAt = shownTake && times.current?.id === shownTake.id && times.current.lines.length === script.spoken.length ? times.current : null;
  const written = useMemo(() => script.spoken.map((l) => ({ role: l.role, name: l.title === "?" ? "cette personne" : l.title, text: l.text, tone: l.tone })), [script]);
  const shownId = shownTake?.id;
  const target = useMemo(() => (shownId ? { take_id: shownId } : null), [shownId]);
  const reload = useCallback(() => { void loadList().catch((e: Error) => setError(e.message)); }, [loadList]);

  if (enabled === null) return <div className="grid h-full place-items-center p-6 text-sm text-muted-foreground">{error ?? "Chargement…"}</div>;
  if (!enabled) return <div className="grid h-full place-items-center p-6 text-sm text-muted-foreground">Plan unique est désactivé (SINGLE_TAKE_ENABLED).</div>;

  const canFix = !!shownTake?.video_url && !extended && !!heardAt && VOICE_LANGUAGES.includes(shownTake.inputs.language);
  if (fixing !== null && canFix && target) {
    return <VoiceFix key={shownTake.id} target={target} title={`Prise du ${dateOf(shownTake)}`} videoUrl={shownTake.video_url!} written={written} spans={heardAt.lines} seconds={heardAt.seconds} firstLine={fixing}
      onClose={() => setFixing(null)} onChanged={reload} />;
  }

  const warning = warnings[form.provider];
  const missing = missingInput(form);
  const price = quote && `${quoteIsMaximum(quote) ? "jusqu'à " : ""}${usd(quote.cents)}`;
  const payArea = quote && (<>
    <Button kind="main" loading={busy} disabled={!quote.within_cap || !!openId || !!warning} onClick={() => void pay()}>Payer {price} et lancer la prise</Button>
    {!quote.within_cap ? <Reason warn>Au-dessus du plafond de {usd(quote.max_cents)} : choisissez une prise plus courte ou 480p.</Reason>
      : openId ? <Reason warn>Une prise est déjà en cours : attendez qu&apos;elle se termine.</Reason>
      : warning ? <Reason warn>{warning}</Reason>
      : <Reason>{form.mode === "extend" ? "+" : ""}{form.seconds} s en {form.resolution} chez {TAKE_PROVIDERS[form.provider]}{quote.credits !== undefined && `, ${quote.credits.toLocaleString("fr-FR")} crédits`}. Relisez tout avant de payer.</Reason>}
  </>);

  const before = extended && shownTake ? Math.max(0, (video.current?.duration || 0) - shownTake.seconds) : 0;
  const pickMoment = (index: number) => {
    const moment = moments[index];
    if (shownTake?.video_url && video.current) { video.current.currentTime = moment.from + before; return; }
    if (shownTake) return;
    show("script");
    const place = scriptMoments(form.script, []).at(index);
    requestAnimationFrame(() => { if (place) { editor.current?.focus(); editor.current?.setSelectionRange(place.start, place.end); } });
  };

  const tiles: TakeTile[] = takes.map((t) => ({
    id: t.id, label: `${dateOf(t)} · ${t.seconds} s`, meta: `${t.resolution} · ${TAKE_PROVIDERS[t.inputs.provider ?? "muapi"]} · ${usd(t.billed_cents ?? t.cents)}`, videoUrl: t.video_url,
    state: { text: STATUS[t.status], tone: t.status === "uncertain" ? "warn" : t.status === "failed" ? "error" : undefined },
    ...(isOpen(t) ? { percent: percentOf(t, now) } : {}),
  }));

  const views: { id: View; label: string }[] = [
    { id: "sources", label: "Départ" }, { id: "script", label: fixes ? `Script (${fixes} à corriger)` : "Script" },
    ...(quote ? [{ id: "review" as const, label: "À relire" }] : []), ...(selected ? [{ id: "take" as const, label: "Prise" }] : []),
  ];

  return (
    <ToolFrame title="Plan unique" tagline="Un plan continu, avec son dialogue." stageRef={stage}
      inputs={<>
        <TakeSettings form={form} edit={edit} act={(work) => void act(work)} busy={busy} onWrite={() => show("script")} />
        <p className="sj-hint">Prenez un personnage fictif, ou une personne qui a donné son accord, et signalez la vidéo comme faite par IA si vous la publiez.</p>
      </>}
      foot={<>
        <TakeOptions form={form} edit={edit} />
        {error && <Note tone="error">{error}</Note>}
        {payArea ?? (<>
          <Button kind="main" loading={busy} disabled={!!missing} onClick={() => void askPrice()}>Voir le prix (gratuit)</Button>
          {missing ? <Reason>{missing}</Reason> : warning ? <Reason warn>{warning}</Reason> : <Reason>Rien n&apos;est payé à cette étape : le prix et tout ce qui sera envoyé s&apos;affichent d&apos;abord.</Reason>}
        </>)}
      </>}
      bar={<Segmented ariaLabel="Affichage" options={views} value={view} onChange={(next) => { setView(next); setClosing(false); }} />}
      strip={<>
        {moments.length > 0 && <ScriptTimeline moments={moments} seconds={shownTake?.seconds ?? form.seconds} at={shownTake?.video_url && at >= before ? at - before : null} onPick={pickMoment}
          hint={shownTake?.video_url ? timesHint(heard.state) : shownTake ? "Le script de cette prise" : "Appuyez sur un moment pour l'écrire"} />}
        <Takes takes={tiles} selectedId={shownTake?.id ?? null} onSelect={select} />
      </>}>

      {view === "sources" && <Sources form={form} />}

      {view === "script" && (
        <div className="tf-doc">
          <label className="tf-field"><span className="tf-field__label">Script : une ligne par moment, les mots à dire entre guillemets</span>
            <textarea ref={editor} className="tf-input tf-input--mono" rows={16} maxLength={MAX_SCRIPT} value={form.script} onChange={(e) => edit({ script: e.target.value })} placeholder={SCRIPT_EXAMPLE} /></label>
          <DirectorNotes form={form} onFix={edit} />
          {director && <DirectorPanel form={form} busy={busy} ask={(body) => call(body)} onUse={(script) => edit({ script })} />}
        </div>)}

      {view === "review" && quote && (
        <div className="tf-doc">
          <h2>À relire avant de payer {price}</h2>
          {quote.warnings.length > 0 && <div className="tf-notes">{quote.warnings.map((w) => <Note key={w}>{w}</Note>)}</div>}
          <TakeReview inputs={quote.inputs} prompt={quote.prompt} />
          <div className="tf-phone"><div className="grid gap-2">{payArea}</div></div>
        </div>)}

      {shownTake && (<>
        {shownTake.video_url ? <Player src={shownTake.video_url} videoRef={video} onTime={setAt} />
          : isOpen(shownTake) ? <ProgressCard title="Création de la prise" percent={percentOf(shownTake, now)} estimated note="Vous pouvez quitter cette page : la prise continue." />
          : <div className="tf-empty"><strong>{STATUS[shownTake.status]}</strong><span>{shownTake.error ?? "Aucun détail."}</span></div>}
        <div className="sj-stage__takebar">
          <div className="sj-takeinfo"><span className="sj-takeinfo__name">{STATUS[shownTake.status]}</span><span className="sj-takeinfo__facts">{dateOf(shownTake)} · {factsOf(shownTake)}</span></div>
          <div className="sj-actionbar">
            {shownTake.status === "uncertain" && shownTake.can_check && (
              <Button disabled={busy} onClick={() => void act(async () => replace((await call<{ take: Take }>({ action: "poll", id: shownTake.id })).take))}>Vérifier à nouveau (gratuit)</Button>)}
            {shownTake.status === "uncertain" && !closing && <Button kind="quiet" disabled={busy} onClick={() => setClosing(true)}>Vérifié : la fermer</Button>}
            {canFix && <Button disabled={busy} onClick={() => setFixing(Math.max(0, heardAt.lines.findLastIndex((l) => at + 0.05 >= l.from)))}>Corriger la voix (gratuit)</Button>}
            {shownTake.video_url && (
              <Button disabled={busy} onClick={() => {
                edit({ provider: "muapi", mode: "extend", video_url: shownTake.video_url!, scene: shownTake.inputs.scene, offscreen: shownTake.inputs.offscreen, language: shownTake.inputs.language, resolution: shownTake.resolution as TakeInputs["resolution"], script: "" });
                show("sources");
              }}>Continuer cette prise</Button>)}
            <Button kind="quiet" disabled={busy} onClick={() => { edit({ ...shownTake.inputs, provider: shownTake.inputs.provider ?? "muapi" }); show("sources"); }}>Reprendre ces réglages</Button>
            {shownTake.video_url && <a className="sj-btn sj-btn--quiet" href={shownTake.video_url} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" /> Ouvrir le fichier</a>}
          </div>
        </div>
        {closing && (
          <div className="tf-note tf-note--warn">
            <p>Cette prise a peut-être été facturée. Avez-vous regardé le tableau de bord du fournisseur ? Une fois fermée, sa vidéo ne pourra plus être récupérée ici.</p>
            <div className="tf-row" style={{ marginTop: 10 }}>
              <Button disabled={busy} onClick={() => void act(async () => { replace((await call<{ take: Take }>({ action: "close", id: shownTake.id })).take); setClosing(false); })}>Oui, la fermer</Button>
              <Button kind="quiet" onClick={() => setClosing(false)}>Non</Button>
            </div>
          </div>)}
        {shownTake.billed_cents !== null && shownTake.billed_cents !== shownTake.cents && <Note>Confirmée à {usd(shownTake.cents)}, facturée {usd(shownTake.billed_cents)} par le fournisseur.</Note>}
        {shownTake.video_url && shownTake.error && <Note>{shownTake.error}</Note>}
      </>)}
    </ToolFrame>
  );
}

export default function SingleTakePage() {
  return <Suspense><SingleTake /></Suspense>;
}
