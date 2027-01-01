"use client";

import { Reason } from "@/components/tool-frame/tool-frame";
import { usd } from "@/lib/renders";
import { french } from "@/lib/studio/french";
import type { GenerationPreview } from "@/lib/studio/preview";
import type { CostInfo } from "./types";

const dollars = (amount: number) => usd(Math.round(amount * 100));

/** The cost in words. The machine must be confirmed to give a price, and the reservation is never called a bill. */
export function CostSummary({ cost, loaded }: { cost: CostInfo | null | undefined; loaded: boolean }) {
  if (!loaded) return <Reason>Vérification du prix…</Reason>;
  const estimate = cost?.gpu ? cost.estimate : null;
  const amount = estimate && (estimate.low_usd === estimate.high_usd ? `environ ${dollars(estimate.low_usd)}` : `de ${dollars(estimate.low_usd)} à ${dollars(estimate.high_usd)}`);
  return (
    <Reason>
      {estimate ? `${estimate.measured ? "Coût mesuré" : "Coût estimé"} : ${amount}. ${french(estimate.basis)}` : "Coût non connu : la machine de calcul n'est pas confirmée."}
      {cost?.reservation_usd != null ? ` ${dollars(cost.reservation_usd)} sont mis de côté par création ; seule la facture Modal fait foi.` : ""}
    </Reason>
  );
}

/** What will really be sent, for whoever wants to check: what differs from the starting settings, and what the workflow fixes. */
export function GenerationPreviewCard({ preview, version }: { preview: GenerationPreview; version: string }) {
  return (
    <dl className="tf-facts">
      <dt>Modèle</dt><dd>{version}</dd>
      <dt>Montage de calcul</dt><dd>{preview.variant ?? "aucun pour ces réglages"}</dd>
      {preview.output && <><dt>Résultat</dt><dd>{preview.output.replace("frames", "images")}</dd></>}
      {preview.reference && <><dt>Image de départ</dt><dd>{preview.reference}</dd></>}
      {preview.changed.map((r) => <div key={r.key} className="contents"><dt>{r.label}, modifié</dt><dd><span className="tf-was">{french(r.defaultValue ?? "") || "vide"}</span> → {french(r.value) || "vide"}</dd></div>)}
      {preview.locked.map((l, i) => <div key={`${l.label}-${i}`} className="contents"><dt>{l.label}, fixe</dt><dd>{l.value}</dd></div>)}
    </dl>
  );
}
