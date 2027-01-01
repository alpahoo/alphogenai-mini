"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type RefObject } from "react";
import { Play, Square } from "lucide-react";
import { ScriptTimeline, type Moment } from "@/components/tool-frame/strip";
import { ProgressCard, useNow } from "@/components/tool-frame/stage";
import { Button, Field, Hint, Note, Reason, Segmented, Step, ToolFrame } from "@/components/tool-frame/tool-frame";
import { GAIN_MAX, SHIFT_MAX, TAKES, TEXT_MAX, JOINED, clamp, isOpen, lineWindow, sampleOf, voiceSamples, type Fix, type Span } from "@/lib/voice-fix";
import { useMix, useSound, type Voice } from "./use-mix";

const API = "/api/admin/voice-fixes";
type Listing = { enabled: boolean; video_url: string; corrected: boolean; fixes: Fix[] };
/** How the chosen take is laid. */
type Laid = { shift: number; from: number; to: number; gain_db: number };
/** One spoken line, as written. `role` tells people apart, `name` is shown. */
export type FixLine = { role: string; name: string; text: string; tone: Moment["tone"] };
type Props = {
  /** Whose video it is: a block of a podcast run, or a single take. */
  target: { run_id: string; block_index: number } | { take_id: string };
  title: string; videoUrl: string; written: FixLine[];
  /** When each line is heard. */
  spans: Span[]; seconds: number; firstLine: number; onClose: () => void;
  /** The video has been replaced. */
  onChanged: () => void;
};

const secs = (s: number) => `${s.toLocaleString("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
const signed = (n: number, unit: string) => `${n > 0 ? "+" : ""}${n} ${unit}`;

async function ask<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Erreur ${res.status}`);
  return json as T;
}

/** The shape of a sound between two moments. */
function Wave({ buffer, from, to, tone }: { buffer: AudioBuffer | null; from: number; to: number; tone: "old" | "new" }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current, g = c?.getContext("2d");
    if (!c || !g) return;
    const w = (c.width = 1200), h = (c.height = 108);
    g.clearRect(0, 0, w, h);
    if (!buffer) return;
    g.fillStyle = getComputedStyle(c).color;
    const data = buffer.getChannelData(0), rate = buffer.sampleRate, step = ((to - from) / w) * 3 * rate;
    for (let x = 0; x < w; x += 3) {
      let peak = 0;
      const start = Math.floor(from * rate + (x / 3) * step);
      for (let k = Math.max(0, start); k < Math.min(data.length, start + step); k += 8) peak = Math.max(peak, Math.abs(data[k]));
      g.fillRect(x, h / 2 - peak * h * 0.9, 2, Math.max(2, peak * h * 1.8));
    }
  }, [buffer, from, to]);
  return <canvas ref={canvas} className={`vf-wave is-${tone}`} aria-hidden="true" />;
}

/** Drags sideways, in seconds. */
function useDrag(lane: RefObject<HTMLDivElement | null>, width: number, move: (seconds: number) => void) {
  const last = useRef<number | null>(null);
  return {
    onPointerDown: (e: PointerEvent) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); last.current = e.clientX; },
    onPointerMove: (e: PointerEvent) => {
      if (last.current === null || !lane.current) return;
      move(((e.clientX - last.current) / lane.current.clientWidth) * width);
      last.current = e.clientX;
    },
    onPointerUp: () => { last.current = null; }, onPointerCancel: () => { last.current = null; },
  };
}

/** « Corriger la voix »: one line of a finished block said again, adjusted on the picture, then kept or not. */
export function VoiceFix({ target, title, videoUrl, written, spans, seconds, firstLine, onClose, onChanged }: Props) {
  const lines = useMemo(() => written.map((l, i) => ({ ...l, from: spans[i].from, to: spans[i].to })), [written, spans]);
  const [line, setLine] = useState(clamp(firstLine, 0, lines.length - 1));
  const [texts, setTexts] = useState<Record<number, string>>({});
  const [sample, setSample] = useState<Record<number, number>>({});
  const [list, setList] = useState<Listing | null>(null);
  const [picked, setPicked] = useState<Record<number, string>>({});
  const [laid, setLaid] = useState<Record<string, Laid>>({});
  const [hear, setHear] = useState<"before" | "after">("after");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const video = useRef<HTMLVideoElement>(null);
  const lane = useRef<HTMLDivElement>(null);
  const { playing, at, play, stop, seek } = useMix(video);

  const where = `${API}?${"take_id" in target ? `take_id=${encodeURIComponent(target.take_id)}` : `run_id=${encodeURIComponent(target.run_id)}&block=${target.block_index}`}`;
  const take_ = useCallback((next: Listing) => { setList(next); if (next.video_url !== videoUrl) onChanged(); }, [videoUrl, onChanged]);
  useEffect(() => { void ask<Listing>(where).then(take_).catch((e: Error) => setError(e.message)); }, [where, take_]);
  const open = list?.fixes.find(isOpen);
  const working = !!open;
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => { if (!lock.current) void ask<Listing>(where).then((n) => { if (!lock.current) take_(n); }).catch(() => undefined); }, 4000);
    return () => clearInterval(timer);
  }, [working, where, take_]);
  const now = useNow(working);

  const send = async (body: Record<string, unknown>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(null);
    try { take_(await ask<Listing>(API, { ...body, ...target })); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { lock.current = false; setBusy(false); }
  };

  // Every take of this line, newest request first.
  const choices = useMemo(() => (list?.fixes ?? []).filter((f) => f.line === line && f.takes.length > 0).reverse()
    .flatMap((fix, group, all) => fix.takes.map((take, n) => ({ id: `${fix.id}:${n}`, fix, take, n, label: `Prise ${(all.length - 1 - group) * TAKES + n + 1}`, used: fix.applied && fix.choice?.take === n }))), [list, line]);
  const current = choices.find((c) => c.id === picked[line]) ?? choices.find((c) => c.used) ?? choices[0];
  const automatic: Laid | null = current ? { shift: 0, from: current.take.from, to: current.take.to, gain_db: 0 } : null;
  const settings = current ? laid[current.id] ?? (current.fix.choice?.take === current.n ? current.fix.choice : automatic!) : null;

  const base = useSound(`${where}&sound=${line}${list ? `&v=${encodeURIComponent(list.video_url.slice(-24))}` : ""}`);
  const voice = useSound(current ? `${where}&id=${current.fix.id}&take=${current.n}` : null);
  const mix: Voice | null = current && settings && voice.buffer ? { buffer: voice.buffer, at: current.take.from + settings.shift, from: settings.from, to: settings.to, gain_db: settings.gain_db } : null;

  const span = lineWindow(spans, line, seconds);
  const x0 = Math.max(0, span.from - 0.6), x1 = Math.min(seconds, span.to + 0.6), width = x1 - x0;
  const pos = (t: number) => `${((t - x0) / width) * 100}%`;
  const lay = (patch: (s: Laid) => Partial<Laid>) => {
    if (!current) return;
    stop();
    setLaid((all) => {
      const was = all[current.id] ?? settings!;
      const next = { ...was, ...patch(was) };
      const from = clamp(next.from, Math.max(x0, current.take.from - 1), next.to - 0.3);
      return { ...all, [current.id]: { shift: clamp(next.shift, -SHIFT_MAX, SHIFT_MAX), gain_db: next.gain_db, from, to: clamp(next.to, from + 0.3, Math.min(x1, current.take.to + 1)) } };
    });
  };
  const dragVoice = useDrag(lane, width, (d) => lay((s) => ({ shift: s.shift + d })));
  const dragFrom = useDrag(lane, width, (d) => lay((s) => ({ from: s.from + d })));
  const dragTo = useDrag(lane, width, (d) => lay((s) => ({ to: s.to + d })));
  const arrows = (side: "from" | "to") => (e: KeyboardEvent) => {
    const d = e.key === "ArrowLeft" ? -0.02 : e.key === "ArrowRight" ? 0.02 : 0;
    if (d) { e.preventDefault(); lay((s) => ({ [side]: s[side] + d })); }
  };

  const listen = (mode: "before" | "after", whole = false, other?: Span) => {
    if (!base.buffer) return;
    const part = other ?? (whole ? { from: 0, to: seconds } : { from: lines[line].from - 0.5, to: lines[line].to + 0.4 });
    void play(base.buffer, mode === "after" ? mix : null, part.from, part.to);
  };
  const choose = (id: string) => { stop(); setHear("after"); setPicked((p) => ({ ...p, [line]: id })); };

  const person = lines[line].name;
  const text = texts[line] ?? current?.fix.text ?? lines[line].text;
  const samples = voiceSamples(lines, line);
  const chosen = sample[line] ?? samples[0];
  const mine = open?.line === line ? open : undefined;
  const away = !!open && ["waiting", "save_waiting"].includes(open.status) && now - Date.parse(open.updated_at) > 45_000;
  const saving = !!open && ["save_waiting", "saving"].includes(open.status);
  const failed = list?.fixes.filter((f) => f.line === line && f.error).at(-1);
  const unchanged = !!current?.used && !!settings && !!current.fix.choice
    && (["shift", "from", "to", "gain_db"] as const).every((k) => Math.abs(settings[k] - current.fix.choice![k]) < 0.0015);
  const moments: Moment[] = lines.map((l) => ({ from: l.from, to: l.to, title: l.name, text: `« ${l.text} »`, tone: l.tone }));
  const closed = list && !list.enabled;
  const cannot = closed ? "Le moteur de voix n'est pas encore relié à AlphoGen." : samples.length === 0 ? `Il faut au moins 3 secondes de la voix de ${person} dans cette vidéo pour la copier.` : !text.trim() ? "Écrivez le texte à dire." : null;

  return (
    <ToolFrame title="Corriger la voix" tagline={`${title}, l'image n'est pas refaite.`}
      inputs={<>
        <Step n={1} title="La réplique" actions={<Button kind="quiet" onClick={() => { stop(); onClose(); }}>Fermer</Button>}>
          <Hint>{person}, de {secs(lines[line].from)} à {secs(lines[line].to)}. Choisissez une autre réplique dans le déroulé.</Hint>
          <textarea className="tf-input" aria-label="Texte à redire" rows={4} maxLength={TEXT_MAX} value={text} onChange={(e) => setTexts((t) => ({ ...t, [line]: e.target.value }))} />
          <Hint>Écrivez un mot comme il se prononce s&apos;il est mal dit, par exemple « Lumen cinq ». Gardez la même phrase : les lèvres ne changent pas.</Hint>
        </Step>
        <Step n={2} title="La voix">
          {samples.length > 1 && (
            <Field label="Voix copiée sur"><select className="tf-input" value={chosen} onChange={(e) => setSample((s) => ({ ...s, [line]: Number(e.target.value) }))}>
              {samples.map((i) => <option key={i} value={i}>{i === line ? "Cette réplique" : `« ${lines[i].text.slice(0, 48)}${lines[i].text.length > 48 ? "…" : ""} »`}</option>)}
            </select></Field>)}
          <Hint>{samples.length > 0 ? chosen === JOINED ? `Les répliques de ${person} sont courtes : sa voix est copiée sur plusieurs, mises bout à bout.` : `La voix de ${person} est copiée depuis cette vidéo. Prenez un passage bien prononcé.` : `Aucun passage assez long pour copier la voix de ${person}.`}</Hint>
          {chosen !== undefined && <Button icon={<Play size={14} aria-hidden="true" />} disabled={!base.buffer} onClick={() => { if (chosen !== JOINED) return listen("before", false, lines[chosen]); if (base.buffer) void play(base.buffer, null, 0, seconds, sampleOf(lines, line, JOINED, seconds).parts); }}>{chosen === JOINED ? "Écouter ces passages" : "Écouter ce passage"}</Button>}
        </Step>
        {settings && (
          <Step n={3} title="Les ajustements">
            <Field label={`Décalage : ${signed(Math.round(settings.shift * 1000), "ms")}`}><input className="tf-range" type="range" min={-SHIFT_MAX * 1000} max={SHIFT_MAX * 1000} step={10} value={Math.round(settings.shift * 1000)} onChange={(e) => { const v = Number(e.target.value) / 1000; lay(() => ({ shift: v })); }} /></Field>
            <Field label={`Volume de la voix : ${signed(settings.gain_db, "dB")}`}><input className="tf-range" type="range" min={-GAIN_MAX} max={GAIN_MAX} step={1} value={settings.gain_db} onChange={(e) => { const v = Number(e.target.value); lay(() => ({ gain_db: v })); }} /></Field>
            <Button kind="quiet" onClick={() => lay(() => automatic!)}>Recaler sur les lèvres</Button>
          </Step>)}
      </>}
      foot={<>
        {error && <Note tone="error">{error}</Note>}
        <Button kind={choices.length > 0 ? "secondary" : "main"} loading={busy && !saving} disabled={!list || working || !!cannot} onClick={() => { stop(); setPicked((p) => { const n = { ...p }; delete n[line]; return n; }); void send({ action: "create", line, text, spans, ...(chosen !== undefined ? { sample: chosen } : {}) }); }}>
          {choices.length > 0 ? `Préparer ${TAKES} autres prises` : `Préparer ${TAKES} prises`}</Button>
        {cannot ? <Reason warn>{cannot}</Reason>
          : open && !mine ? <Reason>Une autre réplique de cette vidéo est en cours.</Reason>
          : <Reason>Gratuit : la voix est fabriquée par votre ordinateur, en deux à trois minutes.</Reason>}
      </>}
      bar={<>
        <Segmented ariaLabel="Comparer" options={[{ id: "before" as const, label: "Avant" }, { id: "after" as const, label: "Après" }]} value={current ? hear : "before"} disabled={!current} onChange={(v) => { setHear(v); listen(v); }} />
        <span className="tf-row">
          {playing ? <Button icon={<Square size={13} aria-hidden="true" />} onClick={stop}>Arrêter</Button> : <>
            <Button icon={<Play size={14} aria-hidden="true" />} disabled={!base.buffer} onClick={() => listen(hear)}>La réplique</Button>
            <Button icon={<Play size={14} aria-hidden="true" />} disabled={!base.buffer} onClick={() => listen(hear, true)}>Toute la vidéo</Button></>}
        </span>
      </>}
      strip={<>
        <ScriptTimeline moments={moments} seconds={seconds} at={at} hint="Appuyez sur une réplique pour la corriger" onPick={(i) => { setLine(i); setHear("after"); setError(null); seek(lines[i].from); }} />
        {current && settings && (
          <div className="tf-timeline">
            <div className="tf-timeline__head"><strong>{current.label}</strong><span>Glissez la voix pour la décaler, les poignées orange pour choisir où elle remplace l&apos;ancienne</span></div>
            <div className="vf-lane"><span>Son d&apos;origine</span><div className="vf-track"><Wave buffer={base.buffer} from={x0} to={x1} tone="old" />
              <span className="vf-off" style={{ left: pos(settings.from), width: `${((settings.to - settings.from) / width) * 100}%` }} />{at >= x0 && at <= x1 && <span className="tf-playhead" style={{ left: pos(at) }} />}</div></div>
            <div className="vf-lane"><span>Voix corrigée</span><div className="vf-track" ref={lane}>
              <div className="vf-clip" style={{ left: pos(current.take.from + settings.shift), width: `${((current.take.to - current.take.from) / width) * 100}%` }} {...dragVoice}><Wave buffer={voice.buffer} from={0} to={current.take.to - current.take.from} tone="new" /></div>
              {(["from", "to"] as const).map((side) => (
                <span key={side} className="vf-handle" role="slider" tabIndex={0} aria-label={side === "from" ? "Début du remplacement" : "Fin du remplacement"} aria-valuemin={x0} aria-valuemax={x1} aria-valuenow={settings[side]} aria-valuetext={secs(settings[side])}
                  style={{ left: pos(settings[side]) }} onKeyDown={arrows(side)} {...(side === "from" ? dragFrom : dragTo)} />))}
              {at >= x0 && at <= x1 && <span className="tf-playhead" style={{ left: pos(at) }} />}</div></div>
          </div>)}
        {choices.length > 0 && (
          <div className="vf-takes" role="group" aria-label="Prises">
            {choices.map((c) => (
              <button key={c.id} type="button" className="vf-take" aria-pressed={c.id === current?.id} onClick={() => choose(c.id)}>
                <b>{c.label}{c.used ? " · gardée" : ""}</b><span>{c.take.doubts.length > 0 ? c.take.doubts.join(". ") : "Aucun doute signalé"}</span></button>))}
          </div>)}
      </>}>

      {(base.failed || voice.failed) && <Note tone="error">Le son n&apos;a pas pu être chargé. Rechargez la page.</Note>}
      {closed && <Note>Pour relier le moteur de voix, ajoutez VOICE_STUDIO_WORKER_SECRET dans Vercel, puis redéployez.</Note>}
      {failed?.error && !working && <Note tone="error">{failed.error}</Note>}
      {open && away && <Note>Votre ordinateur ne répond pas encore. Ouvrez « Moteur de voix » sur son Bureau : la demande l&apos;attend.</Note>}
      {mine && !saving && choices.length === 0
        ? <ProgressCard title={mine.status === "waiting" ? "En attente de votre ordinateur" : `Préparation de ${TAKES} prises`} percent={mine.progress} estimated={false} note="Vous pouvez quitter cette page : le travail continue." />
        : <div className="sj-player-fit"><div className="sj-player" style={{ "--sj-ratio": 16 / 9 } as React.CSSProperties}>
          {/* Its own sound stays off: the mix is played beside it. */}
          <video ref={video} className="sj-player__video" src={videoUrl} muted playsInline preload="auto" aria-label="Vidéo" onClick={() => (playing ? stop() : listen(hear))}
            onLoadedMetadata={(e) => { const v = e.currentTarget; if (v.videoWidth && v.videoHeight) v.parentElement?.style.setProperty("--sj-ratio", String(v.videoWidth / v.videoHeight)); }} /></div></div>}

      <div className="sj-stage__takebar">
        <div className="sj-takeinfo"><span className="sj-takeinfo__name">{current ? `${person} : ${current.label.toLowerCase()}` : `${person} : voix d'origine`}</span>
          <span className="sj-takeinfo__facts">{saving ? "Enregistrement en cours…" : open ? `Préparation : ${open.progress} %` : list?.corrected ? "Cette vidéo contient une voix corrigée" : "Vidéo d'origine"}</span></div>
        <div className="sj-actionbar">
          {open && <Button kind="quiet" disabled={busy} onClick={() => void send({ action: "cancel", id: open.id })}>Annuler la demande</Button>}
          {!open && list?.corrected && <Button kind="quiet" disabled={busy} onClick={() => { stop(); void send({ action: "restore" }); }}>Revenir à l&apos;original</Button>}
          {current && settings && <Button kind="main" loading={saving} disabled={busy || working || unchanged || !voice.buffer} onClick={() => { stop(); void send({ action: "keep", id: current.fix.id, take: current.n, ...settings }); }}>{unchanged ? "Version gardée" : "Garder cette version"}</Button>}
        </div>
      </div>
    </ToolFrame>
  );
}
