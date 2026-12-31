"use client";

import { useEffect, useState, useSyncExternalStore, type ComponentType, type ReactNode } from "react";
import { Cpu, Info, Wallet } from "lucide-react";
import { ACCESS_ENGINES } from "@/lib/comfy/access-engines";
import type { Recipe, RunInput } from "@/vendor/simplijutsu/src/editor/hostContract.mjs";
import SimpliJutsuEditor from "@/vendor/simplijutsu/src/editor/SimpliJutsuEditor.jsx";
import TheirButton from "@/vendor/simplijutsu/src/editor/components/Button.jsx";
import GuidePanel from "@/vendor/simplijutsu/src/shared/page/GuidePanel.jsx";
import PageErrorBoundary from "@/vendor/simplijutsu/src/shared/page/PageErrorBoundary.jsx";
import { createGuidePanel } from "@/vendor/simplijutsu/src/shared/page/pageParts.mjs";
import "@/vendor/simplijutsu/src/host/slots.css";
import "./studio.css";
import { AccountPanel } from "./account-panel";
import { createHost, estimateFor } from "./host";
import { createServerEngine } from "./server-engine";
import { createSimulatedEngine } from "./simulated-engine";

// Their file is plain JavaScript: its `icon = null` would be read as "never an icon".
const Button = TheirButton as ComponentType<{ kind: string; icon: ReactNode; disabled: boolean; onClick: () => void; children: ReactNode }>;

/** What the licences of the models behind a mode allow. */
const LICENCE_NOTES: Record<string, string> = {
  restyle: "Style : pour des essais seulement. Le modèle utilisé interdit l'usage commercial.",
  motion: "Mouvement : réservé à l'administration. Sa licence interdit de l'ouvrir au public, même gratuitement.",
};

/** What our own renders showed, 29 and 30 December 2026. */
const ADVICE: Record<string, string> = {
  people: "Notre meilleur essai : clip cadré à la taille, en 768p, avec une photo en pied puis le visage de face en « Deuxième vue ». Pour un plan proche, préférez Model Jutsu : le visage du clip risque de rester. Un clip de 10 s donne environ 9,4 s de vidéo : gardez un peu de marge à la fin.",
  restyle: "Pour refaire tout le clip dans un autre style : peinture, dessin animé, ville futuriste. L'image donne le style, le lieu et l'allure du personnage ; le clip garde ses gestes et son cadrage. Le visage exact n'est pas gardé : pour garder une personne, préférez Personne ou Mouvement.",
  motion: "Notre meilleur essai : photo de face, les yeux bien visibles, et un clip qui commence dans la même pose. Précisez le lieu, la tenue et la couleur des yeux. C'est aussi le bon choix pour un clip où la personne parle : les lèvres ont suivi la voix.",
};

type RunArea = { recipe: Recipe; input: RunInput | null; onRunLocal: () => void; runLabel: string; disabled: boolean };

const usd = (value: number) => value.toLocaleString("fr-FR", { style: "currency", currency: "USD" });

/** What the next render costs, before it is started. */
function Price({ recipe, input }: Pick<RunArea, "recipe" | "input">) {
  const estimate = input && estimateFor(input, recipe);
  if (!estimate) return null;
  return (
    <p className="sj-reason" style={{ marginBottom: 8 }}>
      <Wallet size={13} aria-hidden="true" />
      <span>
        Prix estimé : <strong>{usd(estimate.usd)}</strong>. {estimate.measured ? "Durée de calcul mesurée sur un essai." : "Jamais mesuré avec ces réglages : ordre de grandeur."}
        {" "}Un rendu bloqué est arrêté, au pire à {usd(estimate.maxUsd)}.
      </span>
    </p>
  );
}

const slotsFor = (simulated: boolean) => ({
  modelsArea: ({ recipe, input, onRunLocal, runLabel, disabled }: RunArea) => (
    <>
      {ADVICE[recipe.mode] ? (
        <p className="sj-reason sj-reason--warn" style={{ marginBottom: 8 }}><Info size={13} aria-hidden="true" /><span>{ADVICE[recipe.mode]}</span></p>
      ) : null}
      {simulated ? null : <Price recipe={recipe} input={input} />}
      <Button kind="main" icon={<Cpu size={16} aria-hidden="true" />} disabled={disabled} onClick={onRunLocal}>{runLabel}</Button>
      {LICENCE_NOTES[recipe.mode] ? (
        <p className="sj-reason sj-reason--warn" style={{ marginTop: 8 }}><Info size={13} aria-hidden="true" /><span>{LICENCE_NOTES[recipe.mode]}</span></p>
      ) : null}
    </>
  ),
});

/** `live`: real renders, paid. Otherwise the whole page works on a simulation. */
export function ReplaceStudio({ live = false }: { live?: boolean }) {
  const [account, setAccount] = useState(false);
  const [{ engine, guide, host, slots }] = useState(() => {
    const engine = live ? createServerEngine() : createSimulatedEngine();
    const guide = createGuidePanel();
    return { engine, guide, host: createHost(engine, guide.open), slots: slotsFor(engine.simulated) };
  });
  const guideText = useSyncExternalStore(guide.subscribe, guide.getSnapshot, guide.getSnapshot);
  useEffect(() => () => engine.dispose(), [engine]);
  // The renders drawer opens the page on its history.
  useEffect(() => { if (live && new URLSearchParams(window.location.search).has("historique")) setAccount(true); }, [live]);

  return (
    <div className="sj-page">
      {engine.simulated ? (
        <p role="note" className="bg-amber-400 px-4 py-1.5 text-center text-sm font-medium text-black" style={{ flex: "none" }}>
          Simulation : aucun rendu, aucune dépense. Le « résultat » affiché est votre clip d&apos;origine, sans changement.
        </p>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-2 text-sm" style={{ flex: "none" }}>
          <span>Rendus réels, payés à Modal : environ {usd(ACCESS_ENGINES.simplijutsu.usdPerSecond * 60)} par minute de calcul.</span>
          <button type="button" onClick={() => setAccount(true)} className="rounded-lg border border-border/60 px-2.5 py-1 hover:bg-muted/40">Dépenses et historique</button>
        </div>
      )}
      <PageErrorBoundary t={host.t} onFail={() => {}}>
        <SimpliJutsuEditor host={host} slots={slots} />
      </PageErrorBoundary>
      {guideText ? <GuidePanel text={guideText} onClose={guide.close} t={host.t} /> : null}
      {account ? <AccountPanel engine={engine} onClose={() => setAccount(false)} /> : null}
    </div>
  );
}
