"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, Play, Trash2, X } from "lucide-react";
import { AccessCard } from "@/components/studio/access-card";
import { failureText } from "@/lib/simplijutsu/config";
import type { StudioEngine } from "./engine";

type PastRun = { id: string; status: string; error_code: string | null; created_at: string; generation_seconds: number | null; params_effective: { prompt?: string; mode?: string; seconds?: number; size?: string } };
const MODES: Record<string, string> = { people: "Personne", things: "Objet", restyle: "Style", motion: "Mouvement" };
const STATUS: Record<string, string> = { queued: "En attente", running: "En cours", done: "Terminé", cancelled: "Annulé" };
const button = "rounded-lg border border-border/60 p-2 hover:bg-muted/40";

/** Spending, access and past renders, beside their studio. */
export function AccountPanel({ engine, onClose }: { engine: StudioEngine; onClose: () => void }) {
  const [runs, setRuns] = useState<PastRun[] | null>(null);
  const [message, setMessage] = useState("");
  const [playing, setPlaying] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/comfy/history?template=simplijutsu&limit=50", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setRuns((await response.json()).items); setMessage("");
    } catch { setMessage("Historique indisponible pour le moment."); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [onClose]);

  const remove = async (id: string) => {
    setConfirming(null);
    try { await engine.remove(id); await load(); } catch { setMessage("Suppression impossible. Réessaie."); }
  };

  return (
    <aside role="dialog" aria-label="Dépenses, accès et historique" className="dark fixed inset-y-0 right-0 z-50 w-full max-w-xl space-y-6 overflow-y-auto border-l border-border/60 bg-background p-5 text-sm text-foreground shadow-2xl">
      <div className="flex items-center justify-between">
        <h1 className="text-base font-semibold">Dépenses, accès et historique</h1>
        <button type="button" autoFocus onClick={onClose} aria-label="Fermer" className={button}><X className="h-4 w-4" /></button>
      </div>
      <AccessCard engine="simplijutsu" refresh={runs?.[0]?.id ?? ""} />
      <section className="space-y-3">
        <h2 className="font-medium">Historique</h2>
        {message ? <p role="alert">{message}</p> : null}
        {runs?.length === 0 ? <p className="text-muted-foreground">Aucun rendu pour le moment.</p> : null}
        <ul className="space-y-3">
          {runs?.map(run => {
            const { mode, seconds, size, prompt } = run.params_effective;
            const path = `run:${run.id}`;
            return (
              <li key={run.id} className="space-y-2 rounded-xl border border-border/60 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium">{MODES[mode ?? ""]} · {seconds?.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s · {size}</p>
                    <p className="line-clamp-2 text-muted-foreground">{prompt}</p>
                    <p className="text-xs text-muted-foreground">
                      {new Date(run.created_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })} · {STATUS[run.status] ?? failureText(run.error_code)}
                      {run.generation_seconds ? ` · ${Math.round(run.generation_seconds)} s de calcul` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    {run.status === "done" ? <>
                      <button type="button" aria-label="Voir la vidéo" onClick={() => setPlaying(playing === run.id ? null : run.id)} className={button}><Play className="h-4 w-4" /></button>
                      <a aria-label="Télécharger" href={engine.downloadUrl(path)} className={button}><Download className="h-4 w-4" /></a>
                    </> : null}
                    {["queued", "running"].includes(run.status) ? null : <button type="button" aria-label="Supprimer" onClick={() => setConfirming(run.id)} className={button}><Trash2 className="h-4 w-4" /></button>}
                  </div>
                </div>
                {confirming === run.id ? (
                  <p className="flex flex-wrap items-center gap-2">Supprimer définitivement ce rendu ?
                    <button type="button" onClick={() => void remove(run.id)} className="rounded-lg bg-red-600 px-3 py-1 text-white">Supprimer</button>
                    <button type="button" onClick={() => setConfirming(null)} className="rounded-lg border border-border/60 px-3 py-1">Garder</button>
                  </p>
                ) : null}
                {playing === run.id ? <video src={engine.mediaUrl(path)} controls autoPlay playsInline className="max-h-[60vh] w-full rounded-lg bg-black" /> : null}
              </li>
            );
          })}
        </ul>
      </section>
    </aside>
  );
}
