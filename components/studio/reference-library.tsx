"use client";

import { useCallback, useEffect, useState } from "react";
import { FolderOpen, Trash2 } from "lucide-react";
import { Button, FileButton, Hint } from "@/components/tool-frame/tool-frame";
import { french } from "@/lib/studio/french";
import { MAX_NAME_LENGTH, cleanName, type LibraryItem } from "@/lib/studio/reference-library";
import type { StudioState } from "./use-studio";

async function api<T>(res: Response): Promise<T> {
  const d = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(d.error ?? "Reference library unavailable");
  return d;
}

/**
 * The saved images. Choosing one only attaches it to the form; it never starts a generation.
 * Deleting one needs a confirmation and never touches a generation.
 */
export function ReferenceLibrary({ s, label, enabled }: { s: StudioState; label: string; enabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<LibraryItem[] | null>(null);
  const [max, setMax] = useState(60);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState<LibraryItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ file: File; name: string } | null>(null);
  const attached = s.reference?.path;
  const chosen = items?.find((i) => i.path === attached);

  const load = useCallback(async () => {
    try {
      const d = await api<{ items: LibraryItem[]; max: number }>(await fetch("/api/admin/studio/references", { cache: "no-store" }));
      setItems(d.items); setMax(d.max); setError("");
    } catch (e) { setItems((prev) => prev ?? []); setError(e instanceof Error ? e.message : "Reference library unavailable"); }
  }, []);
  useEffect(() => { if (open && items === null) void load(); }, [open, items, load]);

  const act = async (work: () => Promise<void>) => {
    setBusy(true); setError("");
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "Request failed"); } finally { setBusy(false); }
  };
  const save = () => act(async () => {
    const name = pending && cleanName(pending.name);
    if (!pending || !name) throw new Error("Give the reference a name (1 to 40 characters)");
    const form = new FormData(); form.append("file", pending.file); form.append("name", name);
    const d = await api<{ item: LibraryItem }>(await fetch("/api/admin/studio/references", { method: "POST", body: form }));
    setItems((prev) => [d.item, ...(prev ?? [])]); setPending(null);
  });
  const remove = (item: LibraryItem) => act(async () => {
    await api(await fetch(`/api/admin/studio/references?id=${encodeURIComponent(item.id)}`, { method: "DELETE" }));
    setItems((prev) => (prev ?? []).filter((i) => i.id !== item.id));
    if (attached === item.path) s.clearReference();
    setConfirming(null);
  });

  return (
    <div className="tf-field" data-testid="reference-library">
      <div className="tf-row"><Button icon={<FolderOpen size={14} aria-hidden="true" />} disabled={!enabled} onClick={() => setOpen(!open)}>{open ? "Fermer mes images" : "Mes images enregistrées"}</Button></div>
      {open && (
        <div className="tf-item">
          {error && <p className="tf-bad" role="alert">{french(error)}</p>}
          {items === null ? <p className="tf-muted tf-small">Chargement…</p> : items.length === 0 ? <p className="tf-muted tf-small">Aucune image enregistrée.</p> : (
            <ul className="tf-picks">
              {items.map((item) => (
                <li key={item.id}>
                  <button type="button" className="tf-pick" aria-pressed={attached === item.path} aria-label={`Prendre ${item.name} comme ${label.toLowerCase()}`} onClick={() => s.selectLibraryReference(item)}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- short-lived private signed URL */}
                    {item.thumb_url ? <img src={item.thumb_url} alt="" draggable={false} /> : <span className="tf-pick__none">Sans aperçu</span>}
                    <span>{item.name}</span>
                  </button>
                </li>))}
            </ul>)}
          {confirming ? (
            <div className="tf-note tf-note--warn" role="alertdialog" aria-label="Supprimer l'image">
              <p>Supprimer « {confirming.name} » pour toujours ? Les créations déjà faites ne changent pas.</p>
              <div className="tf-row" style={{ marginTop: 10 }}><Button loading={busy} onClick={() => void remove(confirming)}>Oui, supprimer</Button><Button kind="quiet" disabled={busy} onClick={() => setConfirming(null)}>Non</Button></div>
            </div>
          ) : pending ? (<>
            <input className="tf-input" value={pending.name} maxLength={MAX_NAME_LENGTH} aria-label="Nom de l'image" placeholder="Nom, par exemple Luz" onChange={(e) => setPending({ ...pending, name: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter") void save(); }} />
            <div className="tf-row"><Button loading={busy} onClick={() => void save()}>Enregistrer</Button><Button kind="quiet" disabled={busy} onClick={() => setPending(null)}>Annuler</Button></div>
          </>) : (
            <div className="tf-row tf-row--wrap">
              <FileButton label="Ajouter une image à mes images" text="Ajouter une image" accept="image/png,image/jpeg,image/webp" disabled={(items?.length ?? 0) >= max}
                onFile={(f) => setPending({ file: f, name: f.name.replace(/\.[^.]+$/, "").slice(0, MAX_NAME_LENGTH) })} />
              {chosen && <Button kind="quiet" icon={<Trash2 size={14} aria-hidden="true" />} onClick={() => setConfirming(chosen)}>Supprimer « {chosen.name} »</Button>}
            </div>)}
          <Hint>Gardées jusqu&apos;à ce que vous les supprimiez. Pour en supprimer une, choisissez-la d&apos;abord.</Hint>
        </div>)}
    </div>
  );
}
