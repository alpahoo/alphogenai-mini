"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ToolFrame } from "@/components/tool-frame/tool-frame";
import { accessSlug } from "@/lib/comfy/access-engines";
import { AccessCard } from "./access-card";
import { CreateFoot, CreateInputs } from "./create-panel";
import { HistoryRail } from "./history-rail";
import { MontageStage, useMontages } from "./montage-panel";
import { ResultBar, ResultStage, type ResultView } from "./result-stage";
import { useStudio } from "./use-studio";

/** « Image et vidéo »: a description becomes a video with sound, or an image. */
export function Studio() {
  const s = useStudio();
  const montages = useMontages();
  const [view, setView] = useState<ResultView>("final");
  const [montageId, setMontageId] = useState<string | null>(null);
  const [access, setAccess] = useState(false);
  const stage = useRef<HTMLElement>(null);
  const settings = useRef<HTMLDivElement>(null);
  const engine = accessSlug(s.model.slug);
  const runId = s.current?.id ?? null;
  const montage = montages.items.find((m) => m.id === montageId) ?? null;
  const { openRun } = s;

  /** On a phone the result is above the settings: bring it on screen. */
  const showStage = useCallback(() => stage.current?.scrollIntoView({ block: "start" }), []);
  useEffect(() => { setView("final"); if (runId) { setMontageId(null); showStage(); } }, [runId, showStage]);

  // The renders drawer can ask for another creation while the page is already open (the first one is opened by the hook).
  const asked = useSearchParams().get("run");
  const shown = useRef(runId); shown.current = runId;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (asked && asked !== shown.current) void openRun(asked);
  }, [asked, openRun]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAccess(false);
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); void s.generate(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [s]);

  return (<>
    <ToolFrame title="Image et vidéo" tagline="Un texte devient une vidéo ou une image." stageRef={stage}
      inputs={<><div ref={settings} style={{ marginBottom: -20 }} /><CreateInputs s={s} /></>}
      foot={<CreateFoot s={s} onAccess={() => setAccess(true)} />}
      bar={montage ? null : <ResultBar s={s} view={view} onView={setView} />}
      strip={<HistoryRail s={s} montages={montages} montageId={montage?.id ?? null} onRun={(id) => { setMontageId(null); void openRun(id); showStage(); }} onMontage={(id) => { setMontageId(id); showStage(); }} />}>
      {montage ? <MontageStage key={montage.id} item={montage} montages={montages} onGone={() => setMontageId(null)} />
        : <ResultStage s={s} view={view} onReuse={() => settings.current?.scrollIntoView({ block: "start" })} />}
    </ToolFrame>

    {access && engine && (
      <div className="dark fixed inset-0 z-50 grid place-items-center p-4 text-foreground" role="dialog" aria-modal="true" aria-label="Dépenses et accès">
        <button type="button" aria-label="Fermer" className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setAccess(false)} />
        <div className="relative max-h-full w-full max-w-2xl overflow-y-auto rounded-2xl bg-background shadow-2xl">
          <AccessCard engine={engine} refresh={runId ?? ""} onSaved={() => void s.refreshReadiness()} />
          <div className="px-5 pb-4 pt-3 text-right"><button type="button" autoFocus onClick={() => setAccess(false)} className="rounded-xl px-4 py-2 text-sm text-muted-foreground hover:bg-muted/60 hover:text-foreground">Fermer</button></div>
        </div>
      </div>)}
  </>);
}
