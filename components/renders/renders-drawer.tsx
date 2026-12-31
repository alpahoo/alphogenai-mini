"use client";

import { useEffect } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import type { RenderItem } from "@/lib/renders";
import type { Renders } from "./use-renders";

const TONE: Record<RenderItem["state"], [string, string]> = {
  running: ["En cours", "bg-violet-500/20 text-violet-200"],
  check: ["À faire", "bg-amber-400/20 text-amber-200"],
  done: ["Terminé", "bg-emerald-500/20 text-emerald-200"],
  failed: ["Échec", "bg-red-500/20 text-red-200"],
  cancelled: ["Annulé", "bg-muted text-muted-foreground"],
};

function Row({ item, onOpen }: { item: RenderItem; onOpen: () => void }) {
  const [label, tone] = TONE[item.state];
  return (
    <li>
      <Link href={item.href} onClick={onOpen} className="block space-y-1.5 rounded-xl border border-border/60 p-3 hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-violet-400">
        <span className="flex items-center justify-between gap-3"><span className="font-medium">{item.tool}</span><span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${tone}`}>{label}</span></span>
        <span className="line-clamp-2 break-words text-muted-foreground">{item.title}</span>
        {item.state === "running" && (
          <span className="block space-y-1">
            <span className="block h-1.5 overflow-hidden rounded-full bg-muted">{item.percent !== null && <span className="block h-full bg-gradient-to-r from-violet-600 to-cyan-500" style={{ width: `${item.percent}%` }} />}</span>
            <span className="block text-xs text-muted-foreground">{item.percent === null ? "Avancement inconnu" : item.estimated ? `Environ ${item.percent} %, estimé d'après la durée habituelle` : `${item.percent} %`}</span>
          </span>)}
        <span className="block break-words text-xs text-muted-foreground">{new Date(item.created_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}{item.detail && ` · ${item.detail}`}</span>
      </Link>
    </li>
  );
}

/** Every render, from any screen. Reading only: opening one goes to its tool. */
export function RendersDrawer({ renders, onClose }: { renders: Renders; onClose: () => void }) {
  const { groups, missing, failed, loading } = renders;
  useEffect(() => {
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [onClose]);

  const sections: [string, RenderItem[], string][] = [
    ["En cours", groups.running, "Aucun rendu en cours."],
    ["À regarder", groups.waiting, "Rien de nouveau."],
    ["Terminés", groups.finished, "Aucun rendu pour le moment."],
  ];
  return (
    <div className="dark fixed inset-0 z-50 text-sm text-foreground">
      <button type="button" aria-label="Fermer les rendus" tabIndex={-1} className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label="Rendus" className="absolute inset-y-0 right-0 flex w-full max-w-md flex-col border-l border-border/60 bg-background shadow-2xl">
        <div className="flex items-center justify-between gap-3 border-b border-border/60 px-5 py-4">
          <h2 className="text-base font-semibold">Rendus</h2>
          <button type="button" autoFocus onClick={onClose} aria-label="Fermer" className="rounded-lg border border-border/60 p-2 hover:bg-muted/40"><X className="h-4 w-4" /></button>
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-5">
          {failed && <p role="alert">Les rendus ne peuvent pas être lus pour le moment. Nouvel essai dans une minute.</p>}
          {missing.length > 0 && <p role="status" className="text-amber-200">Liste incomplète, non lu : {missing.join(", ")}.</p>}
          {loading ? <p className="text-muted-foreground">Chargement…</p> : sections.map(([title, items, empty]) => (
            <section key={title} aria-label={title} className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h3 className="font-medium">{title} <span className="text-muted-foreground">{items.length}</span></h3>
                {title === "À regarder" && items.some((r) => r.state !== "check") && <button type="button" onClick={renders.markAllSeen} className="text-xs text-muted-foreground underline hover:text-foreground">Tout marquer comme vu</button>}
              </div>
              {items.length === 0 ? <p className="text-muted-foreground">{empty}</p> : (
                <ul className="space-y-2">{items.map((item) => <Row key={`${item.source}-${item.id}`} item={item} onOpen={() => { if (item.state === "done" || item.state === "failed") renders.markSeen(item.id); onClose(); }} />)}</ul>)}
            </section>))}
        </div>
      </aside>
    </div>
  );
}
