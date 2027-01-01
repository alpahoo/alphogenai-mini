"use client";

import { builtinPresetsFor, type BuiltinPreset } from "@/lib/studio/builtin-presets";

/**
 * Ready-made examples for the chosen model. Applying one fills settings the model really has and, only when
 * the description is empty, a starting description. It never generates and never authorizes anything.
 */
export function PresetPicker({ slug, onApply }: { slug: string; onApply: (preset: BuiltinPreset) => void }) {
  const presets = builtinPresetsFor(slug);
  if (!presets.length) return null;
  return (
    <select className="tf-input" aria-label="Partir d'un exemple" value="" data-testid="builtin-presets"
      onChange={(e) => { const preset = presets.find((p) => p.id === e.target.value); if (preset) onApply(preset); }}>
      <option value="" disabled>Partir d&apos;un exemple…</option>
      {presets.map((p) => <option key={p.id} value={p.id}>{p.label} ({p.hint})</option>)}
    </select>
  );
}
