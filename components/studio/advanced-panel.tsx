"use client";

import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button, Fold, Hint } from "@/components/tool-frame/tool-frame";
import { optionSupported, paramsByTier } from "@/lib/studio/manifest";
import { deletePreset, listPresets, savePreset, type Preset } from "@/lib/studio/presets";
import { generationPreview } from "@/lib/studio/preview";
import { GenerationPreviewCard } from "./generation-preview";
import { ParamControl } from "./param-control";
import type { StudioState } from "./use-studio";

/** What is rarely changed, folded: fine settings, the administrator's saved settings, and what is really sent. */
export function AdvancedPanel({ s }: { s: StudioState }) {
  const { model, manifest, values } = s;
  const [presets, setPresets] = useState<Preset[]>([]);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState("");
  useEffect(() => { setPresets(listPresets(model.slug)); setPicked(""); }, [model.slug]);
  if (!manifest) return null;
  const fine = paramsByTier(manifest, "advanced");
  const preview = generationPreview(model, manifest, values, s.reference);
  const changed = preview.changed.filter((r) => fine.some((p) => p.key === r.key)).length;
  const preset = presets.find((p) => p.id === picked);

  const save = () => {
    const saved = savePreset(model.slug, name || "Mes réglages", values);
    if (!saved) { s.setError("Ce navigateur ne permet pas d'enregistrer les réglages."); return; }
    setPresets(listPresets(model.slug)); setName(""); s.setNotice(`Réglages « ${saved.name} » enregistrés dans ce navigateur.`);
  };

  return (<>
    <Fold label="Réglages fins" summary={changed ? `${changed} modifié${changed > 1 ? "s" : ""}` : "réglages conseillés"}>
      {fine.map((p) => <ParamControl key={p.key} param={p} value={values[p.key]} error={s.errors[p.key]} onChange={(v) => s.setValue(p.key, v)} isOptionSupported={(o) => optionSupported(manifest, values, !!s.reference, p.key, o)} />)}
    </Fold>
    <Fold label="Mes réglages" summary={presets.length ? `${presets.length} enregistré${presets.length > 1 ? "s" : ""}` : "aucun"}>
      {presets.length > 0 && (
        <div className="tf-row">
          <select className="tf-input" aria-label="Réglages enregistrés" value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="" disabled>Choisir…</option>{presets.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <Button disabled={!preset} onClick={() => { if (preset) { s.applyValues(preset.values); s.setNotice(`Réglages « ${preset.name} » appliqués.`); } }}>Appliquer</Button>
          <Button kind="icon" disabled={!preset} icon={<Trash2 size={14} aria-hidden="true" />} ariaLabel="Supprimer ces réglages enregistrés" onClick={() => { if (preset) { deletePreset(preset.id); setPresets(listPresets(model.slug)); setPicked(""); } }} />
        </div>)}
      <div className="tf-row"><input className="tf-input" value={name} maxLength={60} aria-label="Nom des réglages" placeholder="Nom des réglages actuels" onChange={(e) => setName(e.target.value)} /><Button onClick={save}>Enregistrer</Button></div>
      <Hint>Enregistrés dans ce navigateur seulement, sans la description.</Hint>
    </Fold>
    <Fold label="Détails techniques" summary={model.title}><GenerationPreviewCard preview={preview} version={`${model.title}, version ${manifest.version}`} /></Fold>
  </>);
}
