"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { heardMoments, timesHint, useHeard } from "@/components/tool-frame/heard";
import { ProgressCard, Player, useNow } from "@/components/tool-frame/stage";
import { ScriptTimeline, Takes, type Moment, type TakeTile } from "@/components/tool-frame/strip";
import { Button, Field, FileButton, Fold, Hint, Note, Reason, Segmented, Step, ToolFrame } from "@/components/tool-frame/tool-frame";
import { send } from "@/components/tool-frame/upload";
import { estimatedPercent, usd, usualTakeSeconds } from "@/lib/renders";
import {
  BLOCK_STATUS, IMAGES, PROVIDERS, RUN_STATUS, SHOTS, call, dateOf, isWorking, missingInput, nameOf, soundOf, spokenLines, toPay,
  type Block, type Form, type Line, type Names, type PodcastItem, type Provider, type Quote, type RunItem, type Snapshot,
} from "./shared";
import { VoiceFix } from "@/components/voice-fix/voice-fix";

const POLL_MS = 15_000;
const EMPTY: Form = { podcast_id: "", wide_url: "", host_url: "", guest_url: "", host_name: "", guest_name: "", host_look: "", guest_look: "", block_seconds: 30, provider: "metaso" };
type View = "sources" | "review" | "block" | "final";
/** What is asked before a payment or a closure that a single click must not trigger. */
type Ask = { text: string; yes: string; body: Record<string, unknown> };

const percentOf = (b: Block, now: number) => estimatedPercent(now - Date.parse(b.updated_at), usualTakeSeconds(b.seconds, "480p"));

function Lines({ lines, names, values, onChange }: { lines: Line[]; names: Names; values?: string[]; onChange?: (index: number, text: string) => void }) {
  return (<>{lines.map((l, i) => {
    const label = `${nameOf(l.role, names)}, ${SHOTS[l.shot] ?? l.shot}`;
    return onChange
      ? <Field key={l.id ?? i} label={label}><textarea className="tf-input" rows={2} maxLength={600} value={values?.[i] ?? l.text} onChange={(e) => onChange(i, e.target.value)} /></Field>
      : <p key={l.id ?? i} className="tf-field"><span className="tf-muted tf-small">{label}</span><span>{l.text}</span></p>;
  })}</>);
}

function PodcastMultishot() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [providers, setProviders] = useState<Provider[]>(["metaso", "muapi"]);
  const [warnings, setWarnings] = useState<Partial<Record<Provider, string | null>>>({});
  const [podcasts, setPodcasts] = useState<PodcastItem[]>([]);
  const [runs, setRuns] = useState<RunItem[]>([]);
  const [form, setForm] = useState<Form>(EMPTY);
  // Lines rewritten before the start, by line id. A change asks for a new free quote.
  const [lineTexts, setLineTexts] = useState<Record<string, string>>({});
  const [stale, setStale] = useState(false);
  // Lines being rewritten during a run, by block index.
  const [drafts, setDrafts] = useState<Record<number, string[]>>({});
  const [quote, setQuote] = useState<Quote | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [view, setView] = useState<View>("sources");
  const [blockIndex, setBlockIndex] = useState(0);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  // « Corriger la voix »: the line first shown, or null when the tool is closed.
  const [fixing, setFixing] = useState<number | null>(null);
  // Guards the paid buttons against a double click before React re-renders.
  const lock = useRef(false);
  // A price that comes back after an edit is for something else: it is dropped.
  const edits = useRef(0);
  const stage = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);

  const act = useCallback(async (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { lock.current = false; setBusy(false); }
  }, []);

  const show = useCallback((next: View) => { setView(next); setAsk(null); setAt(0); stage.current?.scrollIntoView({ block: "start" }); }, []);

  const loadList = useCallback(async () => {
    const list = await call<{ enabled: boolean; providers?: Provider[]; provider_warnings?: Partial<Record<Provider, string | null>>; podcasts: PodcastItem[]; runs?: RunItem[] }>();
    setWarnings(list.provider_warnings ?? {});
    setEnabled(list.enabled);
    if (list.providers) setProviders(list.providers);
    setPodcasts(list.podcasts);
    setRuns(list.runs ?? []);
  }, []);

  const open = useCallback(async (id: string) => {
    const next = await call<Snapshot>(undefined, `?run_id=${encodeURIComponent(id)}`);
    setDrafts({});
    setSnap(next);
    // Straight to what matters: the finished video, else the block at work, else the last one made.
    const last = next.blocks.findLast((b) => b.status !== "planned") ?? next.blocks[0];
    setBlockIndex((next.blocks.find(isWorking) ?? last)?.index ?? 0);
    show(next.run.final_url ? "final" : "block");
  }, [show]);

  // The renders drawer opens the page on one run.
  const asked = useSearchParams().get("lancement");
  useEffect(() => { void act(async () => { await loadList(); if (asked) await open(asked); }); }, [act, loadList, open, asked]);

  const runId = snap?.run.id;
  const waiting = !!snap && (snap.run.status === "assembling" || (snap.run.status === "active" && snap.blocks.some(isWorking)));
  useEffect(() => {
    if (!runId || !waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await call<Snapshot>({ action: "poll", run_id: runId });
        // A reply that left before a click must not overwrite what the click returned.
        if (!stopped && !lock.current) setSnap(next);
      } catch { /* asked again at the next tick */ }
      if (!stopped) timer = setTimeout(tick, POLL_MS);
    };
    timer = setTimeout(tick, POLL_MS);
    return () => { stopped = true; clearTimeout(timer); };
  }, [runId, waiting]);

  const edit = (patch: Partial<Form>) => {
    setForm((f) => ({ ...f, ...patch }));
    edits.current++;
    setQuote(null); // the price on screen must match what will be sent
    if (patch.podcast_id !== undefined) setLineTexts({});
    if (view === "review") setView("sources");
  };

  const askPrice = () => act(async () => {
    const version = edits.current;
    const price = await call<Quote>({ action: "quote", ...form, line_texts: lineTexts });
    if (version !== edits.current) return;
    setQuote(price);
    setStale(false);
    show("review");
  });

  const start = () => quote && act(async () => {
    const next = await call<Snapshot>({ action: "start", ...form, line_texts: lineTexts, confirm_cents: quote.total_cents });
    setSnap(next);
    setQuote(null);
    setDrafts({});
    setBlockIndex(0);
    show("block");
  });

  const runAction = (body: Record<string, unknown>) => act(async () => {
    setAsk(null);
    // Refresh even on error: a refused or doubtful send changes the block's status.
    try { setSnap(await call<Snapshot>({ ...body, run_id: runId })); }
    catch (e) {
      setSnap(await call<Snapshot>(undefined, `?run_id=${runId}`).catch(() => snap));
      throw e;
    }
  });

  const leave = () => { setSnap(null); setQuote(null); setDrafts({}); show("sources"); void act(loadList); };

  // The block's video has just been replaced by its corrected version, or put back.
  const reload = useCallback(() => { if (runId) void call<Snapshot>(undefined, `?run_id=${encodeURIComponent(runId)}`).then(setSnap).catch((e: Error) => setError(e.message)); }, [runId]);

  const now = useNow(waiting);
  const block = snap?.blocks.find((b) => b.index === blockIndex) ?? null;
  const shown = view === "final" ? snap?.run.final_url : view === "block" ? block?.video_url : null;
  const source = useMemo(() => {
    if (snap) return view === "final" ? snap.blocks : block ? [block] : [];
    return quote?.blocks ?? [];
  }, [snap, quote, view, block]);
  const names: Names = snap ?? quote ?? {};
  const { host_name, guest_name } = names;
  const spoken = useMemo(() => spokenLines(source, { host_name, guest_name }), [source, host_name, guest_name]);
  // A text changed after the video is not what the video says.
  const outdated = view === "final" ? !!snap?.blocks.some((b) => b.text_changed) : !!block?.text_changed;
  const heard = useHeard(shown, snap && !outdated ? soundOf(snap.run.id, view === "final" ? "final" : blockIndex) : null, spoken);
  const moments: Moment[] = heard.state === "ready" ? heardMoments(spoken, heard.lines, heard.seconds) : spoken.map((l) => ({ ...l, text: `« ${l.text} »` }));

  // Times found in the video are kept while the corrected one is being listened to again.
  const times = useRef<{ key: string; lines: { from: number; to: number }[]; seconds: number } | null>(null);
  const timesKey = `${runId}:${blockIndex}`;
  if (view === "block" && heard.state === "ready") times.current = { key: timesKey, lines: heard.lines, seconds: heard.seconds };
  const known = times.current?.key === timesKey ? times.current : null;

  const blockLines = block?.lines;
  const fixLines = useMemo(() => (blockLines ?? []).map((l) => ({ role: l.role, name: nameOf(l.role, { host_name: snap?.host_name, guest_name: snap?.guest_name }), text: l.text, tone: l.role === "host" ? "on" as const : "off" as const })), [blockLines, snap?.host_name, snap?.guest_name]);
  const fixTarget = useMemo(() => (runId ? { run_id: runId, block_index: blockIndex } : null), [runId, blockIndex]);

  if (enabled === null) return <div className="grid h-full place-items-center p-6 text-sm text-muted-foreground">{error ?? "Chargement…"}</div>;
  if (!enabled) return <div className="grid h-full place-items-center p-6 text-sm text-muted-foreground">Le podcast multi-plans est désactivé (PODCAST_HAPPYWAN_ENABLED).</div>;

  const canFix = !!snap && !!block?.video_url && !!block.lines?.length && !block.text_changed && known?.lines.length === block.lines.length && ["active", "failed", "done"].includes(snap.run.status);
  if (fixing !== null && canFix && fixTarget) return <VoiceFix key={timesKey} target={fixTarget} title={`Bloc ${block.index + 1}`} videoUrl={block.video_url!} written={fixLines} spans={known!.lines} seconds={known!.seconds} firstLine={fixing} onClose={() => setFixing(null)} onChanged={reload} />;

  const active = snap?.run.status === "active";
  const canClose = active || snap?.run.status === "failed";
  const pending = snap ? toPay(snap.blocks) : [];
  const restCents = pending.reduce((sum, b) => sum + b.cents, 0);
  const allReady = !!snap && snap.blocks.length > 0 && snap.blocks.every((b) => b.status === "ready");
  const firstReady = snap?.blocks[0]?.status === "ready";
  const editing = Object.keys(drafts).length > 0;
  const draft = block ? drafts[block.index] : undefined;
  const dropDraft = (index: number) => setDrafts((d) => { const next = { ...d }; delete next[index]; return next; });
  const payLabel = (b: Block) => (b.text_changed ? `Refaire le bloc ${b.index + 1} avec le nouveau texte` : `Payer le bloc ${b.index + 1}`);
  const titleOf = (podcastId: string) => podcasts.find((p) => p.id === podcastId)?.title || "Podcast";
  const missing = missingInput(form);
  const warning = warnings[form.provider];

  const payArea = quote && !stale && (<>
    <Button kind="main" loading={busy} disabled={!quote.within_cap || !!warning} onClick={() => void start()}>Payer le bloc 1 seulement ({usd(quote.blocks[0].cents)})</Button>
    {!quote.within_cap ? <Reason warn>{usd(quote.total_cents)} en tout, au-dessus du plafond de {usd(quote.max_cents)} : raccourcissez le podcast.</Reason>
      : warning ? <Reason warn>{warning}</Reason>
      : <Reason>{quote.total_seconds} s en {quote.blocks.length} bloc{quote.blocks.length > 1 ? "s" : ""} : {usd(quote.total_cents)} en tout chez {PROVIDERS[quote.provider]}{quote.credits !== undefined && ` (${quote.credits.toLocaleString("fr-FR")} crédits)`}. Vous ne payez la suite qu&apos;après avoir vu le premier bloc.</Reason>}
  </>);

  const runFoot = snap && (<>
    {active && firstReady && pending.length > 0 && (
      <Button kind="main" loading={busy} disabled={editing} onClick={() => void runAction({ action: "continue", confirm_cents: restCents })}>
        {pending.length === 1 ? `${payLabel(pending[0])} (${usd(restCents)})` : `Payer les ${pending.length} blocs restants (${usd(restCents)})`}</Button>)}
    {active && firstReady && pending.length > 1 && (
      <Button disabled={busy || editing} onClick={() => void runAction({ action: "continue", only_next: true, confirm_cents: pending[0].cents })}>{payLabel(pending[0])} seulement ({usd(pending[0].cents)})</Button>)}
    {canClose && allReady && pending.length === 0 && <Button kind="main" loading={busy} onClick={() => void runAction({ action: "assemble" })}>Monter la vidéo finale</Button>}
    {snap.run.final_outdated && allReady && <Button kind="main" loading={busy} onClick={() => void runAction({ action: "assemble" })}>Refaire la vidéo finale (gratuit)</Button>}
    {snap.run.status === "assembling" && allReady && <Button disabled={busy} onClick={() => void runAction({ action: "assemble" })}>Relancer le montage (après 30 min)</Button>}
    {editing ? <Reason warn>Enregistrez ou annulez le texte en cours avant de payer.</Reason>
      : snap.blocks.some(isWorking) ? <Reason>Un bloc est en cours de création. Vous pouvez quitter cette page.</Reason>
      : snap.run.status === "assembling" ? <Reason>Le montage final est en cours.</Reason>
      : snap.run.final_outdated ? <Reason>Une voix a été corrigée depuis la vidéo finale.</Reason>
      : active && !firstReady ? <Reason>La suite se paie une fois le premier bloc réussi.</Reason>
      : active && pending.length > 0 ? <Reason>Regardez le premier bloc avant de payer la suite.</Reason> : null}
  </>);

  const pickMoment = (index: number) => { if (shown && video.current) video.current.currentTime = moments[index].from; };

  const tiles: TakeTile[] = snap ? [
    ...snap.blocks.map((b): TakeTile => ({
      id: String(b.index), label: `Bloc ${b.index + 1} · ${b.seconds} s`, meta: b.text_changed ? "Texte changé, à refaire" : `${BLOCK_STATUS[b.status]} · ${usd(b.cents)}`, videoUrl: b.video_url,
      state: { text: BLOCK_STATUS[b.status], tone: b.status === "uncertain" ? "warn" : b.status === "failed" ? "error" : undefined },
      ...(isWorking(b) ? { percent: percentOf(b, now) } : {}),
    })),
    ...(snap.run.final_url ? [{ id: "final", label: "Vidéo finale", meta: "Tous les blocs montés", videoUrl: snap.run.final_url }] : []),
  ] : runs.map((r) => ({
    id: r.id, label: titleOf(r.podcast_id), meta: [dateOf(r.created_at), r.reserved_cents ? usd(r.reserved_cents) : ""].filter(Boolean).join(" · "), videoUrl: r.final_url,
    state: { text: RUN_STATUS[r.status], tone: r.status === "failed" ? "error" as const : r.status === "active" ? "warn" as const : undefined },
  }));

  const views: { id: View; label: string }[] = snap
    ? [{ id: "block", label: `Bloc ${blockIndex + 1}` }, ...(snap.run.final_url ? [{ id: "final" as const, label: "Vidéo finale" }] : [])]
    : [{ id: "sources", label: "Départ" }, ...(quote ? [{ id: "review" as const, label: "À relire" }] : [])];

  const images = IMAGES.filter(([key]) => form[key].startsWith("https://"));

  return (
    <ToolFrame title="Podcast multi-plans" tagline="Deux personnes, plusieurs plans, bloc par bloc." stageRef={stage}
      inputs={snap ? (<>
        <Step title={titleOf(snap.run.podcast_id)} actions={<Button kind="quiet" disabled={busy} onClick={leave}>Changer</Button>}>
          <Hint>{RUN_STATUS[snap.run.status]} · {PROVIDERS[snap.run.provider]} · {usd(snap.run.reserved_cents)} engagés sur {usd(snap.run.max_cents)}</Hint>
          {snap.run.error && <Note tone="error">{snap.run.error}</Note>}
          {canClose && !ask && (
            <Button kind="quiet" disabled={busy || snap.blocks.some(isWorking)} onClick={() => setAsk({ text: "Fermer ce lancement ? Les blocs déjà faits restent facturés.", yes: "Oui, fermer", body: { action: "cancel" } })}>Fermer ce lancement</Button>)}
        </Step>
        {block?.lines && (
          <Step title={`Texte du bloc ${block.index + 1}`}>
            <Lines lines={block.lines} names={snap} values={draft}
              onChange={draft ? (i, text) => setDrafts((d) => ({ ...d, [block.index]: d[block.index].map((t, k) => (k === i ? text : t)) })) : undefined} />
            {draft ? (<>
              <div className="tf-row tf-row--wrap">
                <Button disabled={busy} onClick={() => void act(async () => { setSnap(await call<Snapshot>({ action: "edit_block", run_id: runId, block_index: block.index, texts: draft })); dropDraft(block.index); })}>Enregistrer (gratuit)</Button>
                <Button kind="quiet" disabled={busy} onClick={() => dropDraft(block.index)}>Annuler</Button>
              </div>
              <Hint>{block.status === "planned" ? "La durée et le prix sont recalculés à l'enregistrement." : "La vidéo actuelle reste en place tant que vous ne payez pas le bloc refait."}</Hint>
            </>) : block.editable && <Button disabled={busy} onClick={() => setDrafts((d) => ({ ...d, [block.index]: block.lines!.map((l) => l.text) }))}>Modifier le texte (gratuit)</Button>}
          </Step>)}
      </>) : (<>
        <Step n={1} title="Podcast">
          <select className="tf-input" aria-label="Podcast" value={form.podcast_id} onChange={(e) => edit({ podcast_id: e.target.value })}>
            <option value="">Choisir…</option>
            {podcasts.map((p) => <option key={p.id} value={p.id}>{[p.title || "Sans titre", dateOf(p.created_at), p.language, p.aspect_ratio].filter(Boolean).join(" · ")}</option>)}
          </select>
          <Hint>Le dialogue et les voix viennent d&apos;un podcast déjà créé dans l&apos;espace client.</Hint>
        </Step>
        <Step n={2} title="Images">
          {IMAGES.map(([key, label]) => (
            <div key={key} className="tf-field"><label className="tf-field__label" htmlFor={key}>{label}</label>
              <div className="tf-row">
                <input id={key} className="tf-input" placeholder="https://…" value={form[key]} onChange={(e) => edit({ [key]: e.target.value })} />
                <FileButton label={`Choisir : ${label}`} accept="image/png,image/jpeg,image/webp" disabled={busy} onFile={(file) => void act(async () => edit({ [key]: await send(file) }))} />
              </div>
            </div>))}
        </Step>
        <Step n={3} title="Qui parle">
          <div className="tf-pair">
            <Field label="Prénom à gauche"><input className="tf-input" maxLength={40} placeholder="Paul" value={form.host_name} onChange={(e) => edit({ host_name: e.target.value })} /></Field>
            <Field label="Prénom à droite"><input className="tf-input" maxLength={40} placeholder="Julie" value={form.guest_name} onChange={(e) => edit({ guest_name: e.target.value })} /></Field>
          </div>
          <Field label="À gauche, en quelques mots d'anglais"><input className="tf-input" maxLength={160} placeholder="man, short dark hair, navy turtleneck" value={form.host_look} onChange={(e) => edit({ host_look: e.target.value })} /></Field>
          <Field label="À droite, en quelques mots d'anglais"><input className="tf-input" maxLength={160} placeholder="woman, long curly hair, olive top" value={form.guest_look} onChange={(e) => edit({ guest_look: e.target.value })} /></Field>
        </Step>
      </>)}
      foot={<>
        {!snap && (
          <Fold label="Réglages" summary={`blocs de ${form.block_seconds} s, 480p, ${PROVIDERS[form.provider]}`}>
            <Field label="Durée maximale d'un bloc">
              <select className="tf-input" value={form.block_seconds} onChange={(e) => edit({ block_seconds: Number(e.target.value) })}>{[15, 30, 45].map((s) => <option key={s} value={s}>{s} secondes</option>)}</select></Field>
            <Field label="Fournisseur">
              <select className="tf-input" value={form.provider} onChange={(e) => edit({ provider: e.target.value as Provider })}>{providers.map((p) => <option key={p} value={p}>{PROVIDERS[p]}</option>)}</select></Field>
            <Hint>Le même modèle HappyWan en 480p, agrandi en 720p au montage. Metaso coûte environ un tiers de moins, payé avec ses propres crédits ; vos images et vos voix partent sur ses serveurs en Chine.</Hint>
          </Fold>)}
        {error && <Note tone="error">{error}</Note>}
        {runFoot || payArea || (<>
          <Button kind="main" loading={busy} disabled={!!missing} onClick={() => void askPrice()}>{quote ? "Recalculer le prix (gratuit)" : "Voir le prix (gratuit)"}</Button>
          {missing ? <Reason>{missing}</Reason> : quote ? <Reason>Le texte a changé : recalculez le prix avant de payer.</Reason> : warning ? <Reason warn>{warning}</Reason>
            : <Reason>Rien n&apos;est payé à cette étape : le prix et tout le texte s&apos;affichent d&apos;abord.</Reason>}
        </>)}
      </>}
      bar={<Segmented ariaLabel="Affichage" options={views} value={view} onChange={show} />}
      strip={<>
        {moments.length > 0 && <ScriptTimeline moments={moments} seconds={heard.state === "ready" ? heard.seconds : source.reduce((sum, b) => sum + b.seconds, 0)} at={shown ? at : null} onPick={pickMoment}
          hint={shown ? (outdated ? "Nouveau texte : la vidéo dit encore l'ancien" : timesHint(heard.state)) : "Prévu d'après la durée des voix"} />}
        <Takes title={snap ? "Blocs" : "Lancements"} empty="Chaque podcast lancé apparaît ici." takes={tiles}
          selectedId={!snap ? null : view === "final" ? "final" : String(blockIndex)}
          onSelect={(id) => { if (!snap) void act(() => open(id)); else if (id === "final") show("final"); else { setBlockIndex(Number(id)); show("block"); } }} />
      </>}>

      {!snap && view === "sources" && (images.length === 0
        ? <div className="tf-empty"><strong>Un podcast filmé, avec vos deux personnages</strong><span>Choisissez un podcast, puis ajoutez les trois images. Elles s&apos;afficheront ici.</span></div>
        : <div className={`tf-gallery${images.length === 1 ? " is-single" : ""}`}>{images.map(([key, label]) => (
          <figure key={key}>
            {/* eslint-disable-next-line @next/next/no-img-element -- any public address, only previewed here */}
            <img src={form[key]} alt="" /><figcaption className="tf-muted tf-small">{label}</figcaption>
          </figure>))}</div>)}

      {!snap && view === "review" && quote && (
        <div className="tf-doc">
          <h2>À relire avant de payer</h2>
          {!!quote.warnings?.length && <div className="tf-notes">{quote.warnings.map((w) => <Note key={w}>{w}</Note>)}</div>}
          <p className="tf-muted">Vous pouvez changer chaque réplique, puis recalculer le prix. La nouvelle durée est estimée d&apos;après la voix enregistrée.</p>
          {quote.blocks.map((b) => (
            <section key={b.index} className="grid gap-3">
              <h3>Bloc {b.index + 1} : {b.seconds} s, {usd(b.cents)}</h3>
              <Lines lines={b.lines} names={quote} values={b.lines.map((l) => lineTexts[l.id ?? ""] ?? l.text)}
                onChange={(i, text) => { setLineTexts((t) => ({ ...t, [b.lines[i].id ?? ""]: text })); edits.current++; setStale(true); }} />
              <details><summary className="tf-muted tf-small cursor-pointer">Ce que le modèle reçoit</summary><pre className="tf-pre">{b.prompt}</pre></details>
            </section>))}
          {payArea && <div className="tf-phone"><div className="grid gap-2">{payArea}</div></div>}
        </div>)}

      {snap && view === "block" && block && (<>
        {block.video_url ? <Player src={block.video_url} videoRef={video} onTime={setAt} />
          : isWorking(block) ? <ProgressCard title={`Création du bloc ${block.index + 1}`} percent={percentOf(block, now)} estimated note="Vous pouvez quitter cette page : la création continue." />
          : <div className="tf-empty"><strong>{BLOCK_STATUS[block.status]}</strong><span>{block.error ?? (block.status === "planned" ? "Ce bloc n'est pas encore payé." : "Aucun détail.")}</span></div>}
        <div className="sj-stage__takebar">
          <div className="sj-takeinfo"><span className="sj-takeinfo__name">Bloc {block.index + 1} : {BLOCK_STATUS[block.status].toLowerCase()}</span><span className="sj-takeinfo__facts">{block.seconds} s · 480p · {usd(block.cents)}</span></div>
          <div className="sj-actionbar">
            {canFix && !ask && <Button disabled={busy || editing} onClick={() => setFixing(Math.max(0, known!.lines.findLastIndex((l) => at + 0.05 >= l.from)))}>Corriger la voix (gratuit)</Button>}
            {active && ["ready", "failed", "uncertain"].includes(block.status) && !ask && (
              <Button disabled={busy || editing} onClick={() => setAsk({
                text: block.status === "uncertain" ? `Ce bloc a peut-être déjà été facturé. Avez-vous regardé le tableau de bord de ${PROVIDERS[snap.run.provider]} ? Le refaire coûte ${usd(block.cents)}.`
                  : `Refaire le bloc ${block.index + 1} coûte ${usd(block.cents)}. ${block.status === "ready" ? "La vidéo actuelle sera remplacée." : ""}`,
                yes: `Payer ${usd(block.cents)} et refaire`,
                body: { action: "redo", block_index: block.index, confirm_cents: block.cents, ...(block.status === "uncertain" ? { checked_with_provider: true } : {}) },
              })}>Refaire ce bloc ({usd(block.cents)})</Button>)}
            {block.video_url && <a className="sj-btn sj-btn--quiet" href={block.video_url} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" /> Ouvrir le fichier</a>}
          </div>
        </div>
        {block.video_url && block.error && <Note>{block.error}</Note>}
        {block.text_changed && <Note>Le texte a changé : cette vidéo dit encore l&apos;ancien. Refaites le bloc pour l&apos;utiliser.</Note>}
      </>)}

      {snap?.run.final_url && view === "final" && (<>
        <Player src={snap.run.final_url} videoRef={video} onTime={setAt} />
        <div className="sj-stage__takebar">
          <div className="sj-takeinfo"><span className="sj-takeinfo__name">Vidéo finale</span><span className="sj-takeinfo__facts">{snap.blocks.length} bloc{snap.blocks.length > 1 ? "s" : ""} · {usd(snap.run.reserved_cents)}</span></div>
          <div className="sj-actionbar"><a className="sj-btn sj-btn--quiet" href={snap.run.final_url} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" /> Ouvrir le fichier</a></div>
        </div>
      </>)}

      {ask && (
        <div className="tf-note tf-note--warn" role="alertdialog" aria-label="Confirmer">
          <p>{ask.text}</p>
          <div className="tf-row" style={{ marginTop: 10 }}>
            <Button disabled={busy} onClick={() => void runAction(ask.body)}>{ask.yes}</Button>
            <Button kind="quiet" onClick={() => setAsk(null)}>Non</Button>
          </div>
        </div>)}
    </ToolFrame>
  );
}

export default function PodcastMultishotPage() {
  return <Suspense><PodcastMultishot /></Suspense>;
}
