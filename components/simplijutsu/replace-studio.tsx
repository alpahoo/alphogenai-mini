"use client";

import { useEffect, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { Cpu, Info } from "lucide-react";
import type { Recipe } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import SimpliJutsuEditor from "@/vendor/simplijutsu/src/editor/SimpliJutsuEditor.jsx";
import TheirButton from "@/vendor/simplijutsu/src/editor/components/Button.jsx";
import GuidePanel from "@/vendor/simplijutsu/src/shared/page/GuidePanel.jsx";
import PageErrorBoundary from "@/vendor/simplijutsu/src/shared/page/PageErrorBoundary.jsx";
import { createGuidePanel } from "@/vendor/simplijutsu/src/shared/page/pageParts.mjs";
import "@/vendor/simplijutsu/src/host/slots.css";
import "./studio.css";
import { createHost } from "./host";
import { createSimulatedEngine } from "./simulated-engine";

// Their file is plain JavaScript: its `icon = null` would be read as "never an icon".
const Button = TheirButton as ComponentType<{ kind: string; icon: ReactNode; disabled: boolean; onClick: () => void; children: ReactNode }>;

/** What the licences of the models behind a mode allow. */
const LICENCE_NOTES: Record<string, string> = {
  restyle: "Style : pour des essais seulement. Le modèle utilisé interdit l'usage commercial.",
  motion: "Mouvement : réservé à l'administration. Sa licence interdit de l'ouvrir au public, même gratuitement.",
};

type RunArea = { recipe: Recipe; onRunLocal: () => void; runLabel: string; disabled: boolean };

const slots = {
  modelsArea: ({ recipe, onRunLocal, runLabel, disabled }: RunArea) => (
    <>
      <Button kind="main" icon={<Cpu size={16} aria-hidden="true" />} disabled={disabled} onClick={onRunLocal}>{runLabel}</Button>
      {LICENCE_NOTES[recipe.mode] ? (
        <p className="sj-reason sj-reason--warn" style={{ marginTop: 8 }}><Info size={13} aria-hidden="true" /><span>{LICENCE_NOTES[recipe.mode]}</span></p>
      ) : null}
    </>
  ),
};

export function ReplaceStudio() {
  const [{ engine, guide, host }] = useState(() => {
    const engine = createSimulatedEngine();
    const guide = createGuidePanel();
    return { engine, guide, host: createHost(engine, guide.open) };
  });
  const guideText = useSyncExternalStore(guide.subscribe, guide.getSnapshot, guide.getSnapshot);
  useEffect(() => () => engine.dispose(), [engine]);

  return (
    <div className="sj-page">
      {engine.simulated ? (
        <p role="note" className="bg-amber-400 px-4 py-1.5 text-center text-xs font-medium text-black" style={{ flex: "none" }}>
          Simulation : aucun rendu, aucune dépense. Le « résultat » affiché est votre clip d&apos;origine, sans changement.
        </p>
      ) : null}
      <PageErrorBoundary t={host.t} onFail={() => {}}>
        <SimpliJutsuEditor host={host} slots={slots} />
      </PageErrorBoundary>
      {guideText ? <GuidePanel text={guideText} onClose={guide.close} t={host.t} /> : null}
    </div>
  );
}
