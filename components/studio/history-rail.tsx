"use client";

import { useState } from "react";
import { ListVideo, RefreshCw } from "lucide-react";
import { useNow } from "@/components/tool-frame/stage";
import { Takes, type TakeTile } from "@/components/tool-frame/strip";
import { Button, Segmented } from "@/components/tool-frame/tool-frame";
import { isMontageClip, togglePick, type MontageAudio } from "@/lib/montage/select";
import { isSwapRun } from "@/lib/studio/catalog";
import { french } from "@/lib/studio/french";
import { stageView } from "@/lib/studio/stage";
import { isActive } from "@/lib/studio/status";
import { inlineImage } from "./image-result";
import { MontageBar, type Montages } from "./montage-panel";
import { factsOf, isImageRun, percentOf, shortDate } from "./result-stage";
import type { StudioRun } from "./types";
import type { StudioState } from "./use-studio";

const promptOf = (run?: StudioRun) => String(run?.params_effective?.prompt ?? "").trim() || "Sans description";

/** The creations, newest first, and the montages made from them. */
export function HistoryRail({ s, montages, montageId, onRun, onMontage }: { s: StudioState; montages: Montages; montageId: string | null; onRun: (id: string) => void; onMontage: (id: string) => void }) {
  const items = s.history ?? [];
  const [tab, setTab] = useState<"runs" | "montages">("runs");
  // Montage mode: finished videos chosen in order, then joined. Nothing is generated or reserved.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [audio, setAudio] = useState<MontageAudio>("corrected");
  const now = useNow(items.some((r) => isActive(r.status)));
  const stop = () => { setSelecting(false); setPicked([]); };

  const choose = (id: string) => {
    const run = items.find((r) => r.id === id);
    const clip = !!run && isMontageClip(run, audio);
    if (!selecting) onRun(id);
    else if (clip) setPicked((p) => togglePick(p, id));
  };
  const tiles: TakeTile[] = items.map((run) => {
    const view = stageView(run);
    const thumb = run.status === "done" && isImageRun(run) ? run.assets?.find((a) => a.role === "raw") : undefined;
    return {
      id: run.id, label: promptOf(run), meta: [shortDate(run.created_at), factsOf(run)].filter(Boolean).join(" · "),
      videoUrl: run.preview_url, imageUrl: thumb ? inlineImage(thumb.id) : null,
      state: { text: french(view.label), tone: view.tone === "danger" ? "error" : undefined },
      ...(isActive(run.status) && !isSwapRun(run.template_version) ? { percent: percentOf(run, now) } : {}),
      ...(selecting ? { order: picked.indexOf(run.id) + 1, disabled: !isMontageClip(run, audio) } : {}),
    };
  });
  const made: TakeTile[] = montages.items.map((m) => ({ id: m.id, label: m.name, meta: shortDate(m.created_at), videoUrl: m.url, state: { text: "Montage" } }));
  const tabs = made.length > 0 && !selecting ? <Segmented ariaLabel="Liste" size={26} options={[{ id: "runs", label: "Créations" }, { id: "montages", label: `Montages (${made.length})` }]} value={tab} onChange={setTab} /> : null;

  if (tab === "montages" && made.length > 0) return <Takes title="Montages" takes={made} selectedId={montageId} onSelect={onMontage} actions={tabs} />;
  return (<>
    {selecting && <MontageBar picked={picked} labelOf={(id) => promptOf(items.find((r) => r.id === id))} audio={audio} onCancel={stop}
      onAudio={(a) => { setAudio(a); setPicked((p) => p.filter((id) => { const r = items.find((x) => x.id === id); return !!r && isMontageClip(r, a); })); }}
      onRemove={(id) => setPicked((p) => p.filter((x) => x !== id))} onCreated={() => { stop(); setTab("montages"); void montages.load(); }} />}
    <Takes title="Créations" empty={s.historyError ? french(s.historyError) : s.history === null ? "Chargement…" : "Chaque création s'ajoute ici. Rien n'est écrasé."} takes={tiles} selectedId={montageId ? null : s.current?.id ?? null} onSelect={choose}
      actions={<>{tabs}
        {!selecting && items.some((r) => isMontageClip(r, audio)) && <Button kind="quiet" icon={<ListVideo size={14} aria-hidden="true" />} onClick={() => setSelecting(true)}>Assembler des vidéos</Button>}
        <Button kind="icon" icon={<RefreshCw size={14} aria-hidden="true" />} ariaLabel="Actualiser la liste" onClick={() => void s.refreshHistory()} /></>} />
    {s.historyError && items.length > 0 ? <p role="alert" className="tf-bad">{french(s.historyError)}</p> : null}
    {montages.error && <p role="alert" className="tf-bad">{montages.error}</p>}
  </>);
}
