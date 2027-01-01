"use client";

import { useEffect, useRef } from "react";
import { Button, Fold } from "@/components/tool-frame/tool-frame";
import type { HistoryEntry } from "@/lib/studio/agent/history";
import type { PatchError, PatchErrorCode, Proposal } from "@/lib/studio/agent/patch";
import { french } from "@/lib/studio/french";

/** Longer values (a whole description) are shown as a readable block, not inline. */
export const LONG_VALUE = 120;
const shown = (value: string) => french(value) || "vide";

/** A proposed settings change: what changes and why. Applying fills the form only. */
export function ProposalCard({ proposal, decisionError, onAccept, onReject }: {
  proposal: Proposal; decisionError?: string; onAccept: () => void; onReject: () => void;
}) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => { card.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" }); }, [proposal.id]);
  return (
    <section ref={card} aria-label="Proposition de l'assistant" className="tf-item">
      <strong>Réglages proposés</strong>
      {proposal.rationale && <p className="tf-muted tf-small">{proposal.rationale}</p>}
      {proposal.changes.map((c) => (c.from.length > LONG_VALUE || c.to.length > LONG_VALUE) ? (
        <div key={c.key} className="tf-field"><span>{c.label}</span><p data-long-value className="tf-pre">{c.to || "vide"}</p></div>
      ) : <p key={c.key} className="tf-small" style={{ overflowWrap: "anywhere" }}>{c.label} : <span className="tf-was">{shown(c.from)}</span> → <b>{shown(c.to)}</b></p>)}
      <p className="tf-muted tf-small">Appliquer change seulement les réglages : rien n&apos;est lancé, et vous pouvez encore tout modifier.</p>
      {decisionError && <p role="alert" className="tf-bad">{french(decisionError)}</p>}
      <div className="tf-row"><Button onClick={onAccept}>Appliquer</Button><Button kind="quiet" onClick={onReject}>Refuser</Button></div>
    </section>
  );
}

/** Shown after Apply: the form changed, nothing else. */
export function AppliedNotice({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div role="status" className="tf-note"><p>Réglages mis à jour. Relisez-les : rien n&apos;est lancé.</p>
      <div className="tf-row" style={{ marginTop: 8 }}><Button kind="quiet" onClick={onDismiss}>Compris</Button></div></div>
  );
}

const REFUSALS: Partial<Record<PatchErrorCode, string>> = {
  unknown_param: "un réglage demandé n'existe pas pour ce modèle", locked_param: "un réglage demandé est fixe sur ce modèle", reference_param: "c'est vous qui choisissez l'image de départ",
  wrong_type: "une valeur proposée n'est pas acceptée", invalid_value: "une valeur proposée n'est pas acceptée", no_workflow: "ces réglages ne vont pas ensemble", no_change: "ces réglages sont déjà en place",
};

/** Why a proposal was refused. */
export function ProposalErrors({ errors }: { errors: PatchError[] }) {
  if (!errors.length) return null;
  return <p role="alert" className="tf-note tf-note--error">Proposition refusée : {[...new Set(errors.map((e) => REFUSALS[e.code] ?? "elle est illisible"))].join(", ")}.</p>;
}

/** Local history of the proposals, in this browser only. */
export function AssistantHistory({ entries }: { entries: HistoryEntry[] }) {
  if (!entries.length) return null;
  return (
    <Fold label="Propositions passées" summary={String(entries.length)}>
      {entries.map((e) => (
        <p key={e.id} className="tf-small" style={{ margin: 0, overflowWrap: "anywhere" }}>
          <b>{e.decision === "accepted" ? "Appliquée" : "Refusée"}</b> <time className="tf-muted" dateTime={e.at}>{new Date(e.at).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}</time><br />
          {e.changes.map((c) => `${c.label} : ${shown(c.from)} → ${shown(c.to)}`).join(" · ")}
        </p>))}
    </Fold>
  );
}
