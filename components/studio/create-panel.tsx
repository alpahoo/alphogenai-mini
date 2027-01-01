"use client";

import { Button, Field, Hint, Note, Segmented, Step } from "@/components/tool-frame/tool-frame";
import { modelsFor, type OutputKind } from "@/lib/studio/catalog";
import { french } from "@/lib/studio/french";
import { optionSupported, outputSize, paramsByTier, referenceReachable, referenceSupported } from "@/lib/studio/manifest";
import { AdvancedPanel } from "./advanced-panel";
import { AspectPicker } from "./aspect-picker";
import { AssistantChat } from "./assistant-chat";
import { AppliedNotice, AssistantHistory, ProposalCard, ProposalErrors } from "./assistant-proposal";
import { GenerateBlockers } from "./generate-blockers";
import { CostSummary } from "./generation-preview";
import { ParamControl } from "./param-control";
import { PresetPicker } from "./preset-picker";
import { ReferenceDrop } from "./reference-drop";
import { ReferenceLibrary } from "./reference-library";
import type { StudioState } from "./use-studio";

const KINDS: { id: OutputKind; label: string }[] = [{ id: "video", label: "Vidéo" }, { id: "image", label: "Image" }];

export function CreateInputs({ s }: { s: StudioState }) {
  const { model, manifest, values } = s;
  const choices = modelsFor(model.kind);
  const prompt = manifest?.params.find((p) => p.key === "prompt");
  const text = String(values.prompt ?? "");
  const max = prompt?.maxLength ?? 2000;
  const ref = manifest?.studio?.reference;
  const refOk = !!manifest && referenceReachable(manifest, values);
  const switches = refOk && !!manifest && !referenceSupported(manifest, values);
  const simple = manifest ? paramsByTier(manifest, "simple") : [];
  const size = manifest && outputSize(manifest, values);

  return (<>
    <Step n={1} title="Que créer">
      <Segmented ariaLabel="Que créer" options={KINDS} value={model.kind} onChange={(kind) => { const first = modelsFor(kind)[0]; if (first) s.selectModel(first.slug); }} />
      {choices.length > 1 ? (
        <Field label="Modèle"><select className="tf-input" value={model.slug} onChange={(e) => s.selectModel(e.target.value)}>{choices.map((m) => <option key={m.slug} value={m.slug}>{m.title}</option>)}</select></Field>
      ) : <Hint>{model.kind === "video" ? `Une vidéo avec son et paroles, de 2 à 10 secondes, par ${model.title}.` : `Une image d'environ un million de points, par ${model.title}.`}</Hint>}
    </Step>

    {!manifest ? null : (<>
      <Step n={2} title="Description" actions={<span className="tf-muted tf-small">{text.length} / {max}</span>}>
        <PresetPicker slug={model.slug} onApply={s.applyPreset} />
        <textarea className="tf-input" aria-label="Description" value={text} rows={Math.min(14, Math.max(5, Math.ceil(text.length / 42)))} maxLength={max + 200} placeholder={prompt?.help} onChange={(e) => s.setValue("prompt", e.target.value)} />
        {s.errors.prompt && text.length > 0 ? <p className="tf-bad" role="alert">{french(s.errors.prompt)}</p> : text.length > 0 ? <Hint>{prompt?.help}</Hint> : null}
        <AssistantChat s={s} />
        {s.assistant.proposal && <ProposalCard proposal={s.assistant.proposal} decisionError={s.assistant.decisionError} onAccept={s.assistant.accept} onReject={s.assistant.reject} />}
        {s.assistant.applied && !s.assistant.proposal && <AppliedNotice onDismiss={s.assistant.dismissApplied} />}
        <ProposalErrors errors={s.assistant.errors} />
        <AssistantHistory entries={s.assistant.history} />
      </Step>

      {ref && (
        <Step n={3} title={ref.label}>
          <ReferenceDrop label={ref.label} accept={ref.accept} reference={s.reference} uploading={s.busy === "uploading"} supported={refOk}
            note={switches ? "Facultatif. Avec une image de départ, la qualité passera en Turbo." : undefined} onFile={(f) => void s.uploadReference(f)} onClear={s.clearReference} />
          {ref && <ReferenceLibrary s={s} label={ref.label} enabled={refOk || !!s.reference} />}
        </Step>)}

      <Step n={ref ? 4 : 3} title={ref ? "Format, durée et qualité" : "Format"}>
        {simple.map((p) => p.key === "aspect" && p.options ? (
          <div key={p.key} className="tf-field">
            <AspectPicker options={p.options} value={String(values[p.key] ?? "")} onChange={(v) => s.setValue(p.key, v)} labels={p.optionLabels} />
            <Hint>{p.optionLabels?.[String(values[p.key])]}{size ? `, ${size.join(" × ")} points` : ""}</Hint>
          </div>
        ) : <ParamControl key={p.key} param={p} value={values[p.key]} error={s.errors[p.key]} onChange={(v) => s.setValue(p.key, v)} isOptionSupported={(o) => optionSupported(manifest, values, !!s.reference, p.key, o)} />)}
        <AdvancedPanel s={s} />
      </Step>
      <Hint>Signalez ce que vous publiez comme fait par IA, et n&apos;utilisez une personne réelle qu&apos;avec son accord.</Hint>
    </>)}
  </>);
}

/** Under the settings: messages, the price, and the only button that starts a creation. */
export function CreateFoot({ s, onAccess }: { s: StudioState; onAccess: () => void }) {
  const left = s.readiness.allowance;
  return (<>
    {s.error ? <Note tone="error">{french(s.error)}</Note> : null}
    {s.notice && !s.error ? <p role="status" className="tf-note">{s.notice}</p> : null}
    <Button kind="main" loading={s.busy === "submitting"} disabled={!s.canGenerate} onClick={() => void s.generate()}>{s.model.kind === "video" ? "Créer la vidéo" : "Créer l'image"}</Button>
    {s.busy === "idle" && <GenerateBlockers blockers={s.blockerList} />}
    <CostSummary cost={s.readiness.cost} loaded={s.readiness.loaded} />
    <p className="sj-reason"><span><button type="button" className="tf-link" onClick={onAccess}>Dépenses et accès</button>
      {left ? left.unlimited_runs ? " · rendus sans limite" : ` · ${left.remaining_runs} rendu${left.remaining_runs > 1 ? "s" : ""} restant${left.remaining_runs > 1 ? "s" : ""}` : ""}</span></p>
  </>);
}
