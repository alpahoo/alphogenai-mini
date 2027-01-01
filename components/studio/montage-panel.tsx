"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Download, Trash2, X } from "lucide-react";
import { Player } from "@/components/tool-frame/stage";
import { Button, Segmented } from "@/components/tool-frame/tool-frame";
import { MAX_MONTAGE_CLIPS, MAX_NAME_LENGTH, MIN_MONTAGE_CLIPS, type MontageItem } from "@/lib/montage/files";
import { canMakeMontage, formatBytes, montageRequestBody, type MontageAudio } from "@/lib/montage/select";
import { french } from "@/lib/studio/french";

async function api<T>(res: Response, fallback: string): Promise<T> {
  const d = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(d.error ?? fallback);
  return d;
}
const say = (e: unknown, fallback: string) => french(e instanceof Error ? e.message : fallback);

/** The administrator's montages: read, downloaded, deleted. */
export function useMontages() {
  const [items, setItems] = useState<MontageItem[]>([]);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try { setItems((await api<{ items: MontageItem[] }>(await fetch("/api/admin/studio/montages", { cache: "no-store" }), "Montages unavailable")).items); setError(""); }
    catch (e) { setError(say(e, "Montages unavailable")); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const link = useCallback(async (id: string, download: boolean) => (await api<{ url: string }>(await fetch(`/api/admin/studio/montages?id=${encodeURIComponent(id)}${download ? "&download=1" : ""}`, { cache: "no-store" }), "Montage unavailable")).url, []);
  const remove = useCallback(async (id: string) => {
    await api(await fetch(`/api/admin/studio/montages?id=${encodeURIComponent(id)}`, { method: "DELETE" }), "Could not delete the montage");
    setItems((prev) => prev.filter((i) => i.id !== id));
  }, []);
  return { items, error, load, link, remove };
}
export type Montages = ReturnType<typeof useMontages>;

/** The chosen videos in order, the sound to use, a name. Joining them starts no creation and costs nothing. */
export function MontageBar({ picked, labelOf, audio, onAudio, onRemove, onCancel, onCreated }: {
  picked: string[]; labelOf: (id: string) => string; audio: MontageAudio; onAudio: (a: MontageAudio) => void;
  onRemove: (id: string) => void; onCancel: () => void; onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const make = async () => {
    setBusy(true); setError("");
    try {
      await api(await fetch("/api/admin/studio/montages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(montageRequestBody(picked, audio, name)) }), "The montage could not be built.");
      onCreated();
    } catch (e) { setError(say(e, "The montage could not be built.")); }
    finally { setBusy(false); }
  };
  return (
    <div className="tf-note" data-testid="montage-bar" style={{ display: "grid", gap: 10 }}>
      <p>Choisissez ci-dessous des vidéos du même format, dans l&apos;ordre voulu. Elles seront mises bout à bout dans un seul fichier, gratuitement.</p>
      {picked.length > 0 && <div className="tf-row tf-row--wrap">{picked.map((id, i) => <Button key={id} kind="quiet" icon={<X size={14} aria-hidden="true" />} ariaLabel={`Retirer la vidéo ${i + 1}`} onClick={() => onRemove(id)}>{`${i + 1}. ${labelOf(id).slice(0, 24)}`}</Button>)}</div>}
      <div className="tf-row tf-row--wrap">
        <Segmented ariaLabel="Son du montage" options={[{ id: "corrected", label: "Son recalé" }, { id: "original", label: "Son d'origine" }]} value={audio} onChange={onAudio} />
        <input className="tf-input" style={{ flex: "1 1 160px" }} value={name} maxLength={MAX_NAME_LENGTH} aria-label="Nom du montage" placeholder="Nom (facultatif)" onChange={(e) => setName(e.target.value)} />
        <Button loading={busy} disabled={!canMakeMontage(picked)} onClick={() => void make()}>Assembler{picked.length ? ` (${picked.length})` : ""}</Button>
        <Button kind="quiet" disabled={busy} onClick={onCancel}>Annuler</Button>
      </div>
      {picked.length < MIN_MONTAGE_CLIPS && <p className="tf-muted tf-small">De {MIN_MONTAGE_CLIPS} à {MAX_MONTAGE_CLIPS} vidéos.</p>}
      {error && <p role="alert" className="tf-bad">{error}</p>}
    </div>
  );
}

/** One montage in the middle of the page, like any other result. */
export function MontageStage({ item, montages, onGone }: { item: MontageItem; montages: Montages; onGone: () => void }) {
  const [url, setUrl] = useState(item.url);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const retried = useRef(false);
  const act = async (work: () => Promise<void>) => { setBusy(true); setError(""); try { await work(); } catch (e) { setError(say(e, "Montage unavailable")); } finally { setBusy(false); } };
  const renew = () => { if (retried.current) { setUrl(null); return; } retried.current = true; void act(async () => setUrl(await montages.link(item.id, false))); };
  const download = () => act(async () => { const a = document.createElement("a"); a.href = await montages.link(item.id, true); a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove(); });
  return (<>
    {url ? <Player src={url} videoRef={video} onError={renew} /> : <div className="tf-empty"><span>Ce montage ne peut pas être lu pour le moment.</span></div>}
    <div className="sj-stage__takebar">
      <div className="sj-takeinfo"><span className="sj-takeinfo__name">{item.name}</span><span className="sj-takeinfo__facts">{["Montage", formatBytes(item.bytes)].filter(Boolean).join(" · ")}</span></div>
      <div className="sj-actionbar">
        <Button icon={<Download size={14} aria-hidden="true" />} disabled={busy} onClick={() => void download()}>Télécharger</Button>
        <Button kind="quiet" icon={<Trash2 size={14} aria-hidden="true" />} disabled={busy} onClick={() => setConfirming(true)}>Supprimer</Button>
      </div>
    </div>
    {error && <p role="alert" className="tf-note tf-note--error">{error}</p>}
    {confirming && (
      <div className="tf-note tf-note--warn" role="alertdialog" aria-label="Confirmer la suppression">
        <p>Supprimer le montage « {item.name} » pour toujours ? Les vidéos qui l&apos;ont servi ne changent pas.</p>
        <div className="tf-row" style={{ marginTop: 10 }}><Button loading={busy} onClick={() => void act(async () => { await montages.remove(item.id); onGone(); })}>Oui, supprimer</Button><Button kind="quiet" disabled={busy} onClick={() => setConfirming(false)}>Non</Button></div>
      </div>)}
  </>);
}
