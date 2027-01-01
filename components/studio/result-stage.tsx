"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Copy, Download, Play, RefreshCw, Shuffle, Trash2 } from "lucide-react";
import { Player, ProgressCard, useNow } from "@/components/tool-frame/stage";
import { Button, Note, Segmented } from "@/components/tool-frame/tool-frame";
import { estimatedPercent, usualStudioSeconds } from "@/lib/renders";
import { isSwapRun, modelForTemplateVersion, runTitle } from "@/lib/studio/catalog";
import { french } from "@/lib/studio/french";
import { stageView } from "@/lib/studio/stage";
import { errorMessage, isActive } from "@/lib/studio/status";
import { ImageCompare, ImageDownloads, PrivateImage } from "./image-result";
import type { StudioAsset, StudioRun } from "./types";
import type { StudioState } from "./use-studio";

export type ResultView = "final" | "raw" | "compare";
export const shortDate = (iso?: string | null) => iso ? new Date(iso).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
export const isImageRun = (run: StudioRun) => modelForTemplateVersion(run.template_version).kind === "image";
const QUALITY: Record<string, string> = { turbo: "Turbo", full: "qualité complète" };
/** What was asked, in short: "5 s · 9:16 · Turbo", or the tool's name for a swap. */
export function factsOf(run: StudioRun): string {
  const p = run.params_effective ?? {};
  const seconds = typeof p.seconds === "number" ? `${p.seconds.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s` : "";
  return [isSwapRun(run.template_version) ? runTitle(run.template_version).split(" · ")[0] : isImageRun(run) ? "Image" : "", seconds, p.aspect, QUALITY[String(p.quality)], p.resolution].filter(Boolean).join(" · ");
}
export const percentOf = (run: StudioRun, now: number) => estimatedPercent(now - Date.parse(run.created_at ?? ""), usualStudioSeconds(isImageRun(run) ? "image" : "video", run.params_effective ?? {}));

/** A private link, renewed once when it has expired. */
function useMediaUrl(s: StudioState, assetId: string) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const retried = useRef(false);
  const { signMedia } = s;
  useEffect(() => {
    let live = true; retried.current = false; setFailed(false); setUrl(null);
    signMedia(assetId).then((u) => { if (live) setUrl(u); }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- signed once per file; an expired link is renewed on error
  }, [assetId]);
  const onError = useCallback(async () => {
    if (retried.current) { setFailed(true); return; }
    retried.current = true;
    try { setUrl(await signMedia(assetId, { force: true })); } catch { setFailed(true); }
  }, [assetId, signMedia]);
  return { url, failed, onError };
}

const Unavailable = () => <div className="tf-empty"><span>Cette vidéo ne peut pas être lue pour le moment. Rechargez la page.</span></div>;

function MainVideo({ s, asset }: { s: StudioState; asset: StudioAsset }) {
  const media = useMediaUrl(s, asset.id);
  const video = useRef<HTMLVideoElement>(null);
  if (media.failed) return <Unavailable />;
  return media.url ? <Player src={media.url} videoRef={video} onError={() => void media.onError()} /> : <div className="tf-empty"><span>Ouverture…</span></div>;
}

function SideVideo({ s, asset, label, muted, videoRef }: { s: StudioState; asset: StudioAsset; label: string; muted: boolean; videoRef: React.Ref<HTMLVideoElement> }) {
  const media = useMediaUrl(s, asset.id);
  return <figure>{media.failed ? <Unavailable /> : media.url ? <video ref={videoRef} src={media.url} controls playsInline muted={muted} preload="metadata" onError={() => void media.onError()} /> : null}<figcaption className="tf-muted tf-small">{label}{muted ? ", sans le son" : ""}</figcaption></figure>;
}

function VideoCompare({ s, raw, final }: { s: StudioState; raw: StudioAsset; final: StudioAsset }) {
  const left = useRef<HTMLVideoElement>(null), right = useRef<HTMLVideoElement>(null);
  const playBoth = () => { for (const v of [left.current, right.current]) if (v) { v.currentTime = 0; void v.play().catch(() => undefined); } };
  return (<>
    <div className="tf-gallery tf-gallery--pair"><SideVideo s={s} asset={raw} label="Origine" muted videoRef={left} /><SideVideo s={s} asset={final} label="Son recalé" muted={false} videoRef={right} /></div>
    <div className="tf-row" style={{ justifyContent: "center" }}><Button icon={<Play size={14} aria-hidden="true" />} onClick={playBoth}>Lire les deux</Button></div>
  </>);
}

/** Which version of the result is shown, above it. */
export function ResultBar({ s, view, onView }: { s: StudioState; view: ResultView; onView: (view: ResultView) => void }) {
  const run = s.current;
  if (!run || run.status !== "done") return null;
  if (isImageRun(run)) {
    const other = s.compareCandidates(run.id)[0];
    return other ? <Segmented ariaLabel="Affichage" options={[{ id: "one", label: "Image" }, { id: "two", label: "Comparer" }]} value={s.compareWith ? "two" : "one"} onChange={(v) => s.setCompareWith(v === "two" ? other.id : null)} /> : null;
  }
  const both = ["final", "raw"].every((role) => run.assets?.some((a) => a.role === role));
  return both ? <Segmented ariaLabel="Affichage" options={[{ id: "final", label: "Son recalé" }, { id: "raw", label: "Origine" }, { id: "compare", label: "Comparer" }]} value={view} onChange={onView} /> : null;
}

export function ResultStage({ s, view, onReuse }: { s: StudioState; view: ResultView; onReuse: () => void }) {
  const run = s.current;
  const now = useNow(!!run && isActive(run.status), 2_000);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => setConfirming(false), [run?.id]);

  if (!run) {
    return s.reference?.previewUrl ? (
      // eslint-disable-next-line @next/next/no-img-element -- local or short-lived private image
      <div className="tf-gallery is-single"><figure><img src={s.reference.previewUrl} alt="" /><figcaption className="tf-muted tf-small">La vidéo commencera par cette image</figcaption></figure></div>
    ) : <div className="tf-empty"><strong>{s.model.kind === "video" ? "Une vidéo à partir d'un texte" : "Une image à partir d'un texte"}</strong><span>Décrivez ce que vous voulez, ou partez d&apos;un exemple. Le résultat s&apos;affichera ici.</span></div>;
  }

  const raw = run.assets?.find((a) => a.role === "raw"), final = run.assets?.find((a) => a.role === "final");
  const image = isImageRun(run), swap = isSwapRun(run.template_version);
  const stage = stageView(run);
  const active = isActive(run.status);
  const video = view === "raw" ? raw ?? final : final ?? raw;
  const prompt = String(run.params_effective?.prompt ?? "");
  const remove = async () => { setDeleting(true); await s.removeRun(run.id); setDeleting(false); setConfirming(false); };
  const reuse = (keepSeed: boolean) => { s.reuse(run, keepSeed); onReuse(); };

  return (<>
    {run.status === "loading" ? <div className="tf-empty"><span>Ouverture…</span></div>
      : active && swap ? <div className="tf-empty"><strong>En cours</strong><span>Cette vidéo vient de {runTitle(run.template_version).split(" · ")[0]} : son avancement est affiché là-bas.</span></div>
      : active ? <ProgressCard title={image ? "Création de l'image" : "Création de la vidéo"} percent={percentOf(run, now)} estimated note={`${french(stage.description)} Vous pouvez quitter cette page.`} />
      : run.status !== "done" ? <div className="tf-empty"><strong>{french(stage.label)}</strong><span>{french(errorMessage(run.error_code) ?? stage.description)}</span></div>
      : image && raw ? (s.compareWith ? <ImageCompare s={s} run={run} /> : <div className="tf-gallery is-single"><PrivateImage asset={raw} s={s} /></div>)
      : view === "compare" && raw && final ? <VideoCompare s={s} raw={raw} final={final} />
      : video ? <MainVideo key={video.id} s={s} asset={video} /> : <div className="tf-empty"><span>Le fichier de cette création n&apos;existe plus.</span></div>}

    {run.status !== "loading" && (
      <div className="sj-stage__takebar">
        <div className="sj-takeinfo"><span className="sj-takeinfo__name">{french(stage.label)}</span><span className="sj-takeinfo__facts">{[shortDate(run.created_at), factsOf(run), run.generation_seconds ? `calcul ${Math.round(run.generation_seconds)} s` : ""].filter(Boolean).join(" · ")}</span></div>
        <div className="sj-actionbar">
          {run.status === "queued" && !run.dispatched && <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void s.retryDispatch(run.id)}>Renvoyer la demande</Button>}
          {run.status === "done" && image && raw && <ImageDownloads s={s} run={run} asset={raw} />}
          {run.status === "done" && !image && final && <Button icon={<Download size={14} aria-hidden="true" />} onClick={() => void s.download(final.id)}>Télécharger</Button>}
          {run.status === "done" && !image && raw && <Button kind="quiet" onClick={() => void s.download(raw.id)}>Télécharger l&apos;origine</Button>}
          {!swap && <Button kind="quiet" icon={<Copy size={14} aria-hidden="true" />} onClick={() => reuse(true)}>Reprendre ces réglages</Button>}
          {!swap && <Button kind="quiet" icon={<Shuffle size={14} aria-hidden="true" />} onClick={() => reuse(false)}>Préparer une variante</Button>}
          {!active && <Button kind="quiet" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => setConfirming(true)}>Supprimer</Button>}
        </div>
      </div>)}
    {confirming && !active && (
      <div className="tf-note tf-note--warn" role="alertdialog" aria-label="Confirmer la suppression">
        <p>Supprimer cette création et ses fichiers pour toujours ?{run.finance_status === "awaiting_reconciliation" ? " Sa facture n'est pas encore vérifiée : la dépense reste comptée." : ""}</p>
        <div className="tf-row" style={{ marginTop: 10 }}><Button loading={deleting} onClick={() => void remove()}>Oui, supprimer</Button><Button kind="quiet" disabled={deleting} onClick={() => setConfirming(false)}>Non</Button></div>
      </div>)}
    {run.status !== "loading" && !active && run.status !== "done" && <Note>Rien n&apos;est relancé tout seul. Une machine a pu être payée : regardez « Dépenses et accès ».</Note>}
    {prompt && <details className="tf-small"><summary className="tf-muted" style={{ cursor: "pointer" }}>Description utilisée</summary><p style={{ margin: "6px 0 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{prompt}</p></details>}
  </>);
}
