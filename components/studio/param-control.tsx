"use client";

import { Dices } from "lucide-react";
import { Button, Segmented } from "@/components/tool-frame/tool-frame";
import { french } from "@/lib/studio/french";
import { optionLabel, randomSeed, type ManifestParam } from "@/lib/studio/manifest";

interface Props {
  param: ManifestParam;
  value: string | number | undefined;
  error?: string;
  onChange: (value: string | number) => void;
  isOptionSupported?: (option: string) => boolean;
}

/** One setting declared by the model: its name, its value, its control, and what it does or what is wrong. */
export function ParamControl({ param, value, error, onChange, isOptionSupported }: Props) {
  const id = `param-${param.key}`;
  const decimals = String(param.step ?? 1).split(".")[1]?.length ?? 0;
  const min = param.min ?? 0, max = param.max ?? 100, step = param.step ?? 1;
  const n = value === "" || value === undefined ? Number(param.default ?? min) : Number(value);
  const options = param.options ?? [];
  const possible = options.filter((o) => isOptionSupported?.(o) ?? true);
  const aside = param.key === "seed" ? (value === undefined || value === "" ? "au hasard" : "fixée")
    : param.widget === "number" ? `${n.toLocaleString("fr-FR", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}${param.unit ? ` ${param.unit}` : ""}`
    : param.widget === "text" ? `${String(value ?? "").length} / ${param.maxLength ?? 2000}` : null;

  return (
    <div className="tf-field">
      <div className="tf-head">
        {param.widget === "select" && options.length <= 3 ? <span className="tf-field__label">{param.label}</span> : <label htmlFor={id} className="tf-field__label">{param.label}</label>}
        {aside && <span className="tf-muted tf-small">{aside}</span>}
      </div>
      {param.widget === "select" && options.length <= 3 ? (
        // An option without a workflow is not offered; the help line under it says why.
        <Segmented ariaLabel={param.label} options={possible.map((o) => ({ id: o, label: optionLabel(param, o) }))} value={String(value ?? "")} onChange={onChange} />
      ) : param.widget === "select" ? (
        <select id={id} className="tf-input" value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => <option key={o} value={o} disabled={!possible.includes(o)}>{optionLabel(param, o)}</option>)}
        </select>
      ) : param.widget === "text" ? (
        <textarea id={id} rows={3} className="tf-input" value={String(value ?? "")} maxLength={(param.maxLength ?? 2000) + 100} onChange={(e) => onChange(e.target.value)} />
      ) : param.key === "seed" ? (
        <div className="tf-row">
          <input id={id} className="tf-input" inputMode="numeric" value={value ?? ""} placeholder="Au hasard"
            onChange={(e) => { const v = e.target.value.replace(/[^0-9]/g, ""); onChange(v === "" ? "" : Number(v)); }} />
          <Button kind="icon" icon={<Dices size={16} aria-hidden="true" />} ariaLabel="Tirer une graine et la garder" onClick={() => onChange(randomSeed())} />
          {value !== undefined && value !== "" && <Button kind="quiet" onClick={() => onChange("")}>Au hasard</Button>}
        </div>
      ) : param.widget === "number" && (max - min) / step <= 100 ? (
        <input id={id} type="range" className="tf-range" min={min} max={max} step={step} value={n} aria-valuetext={aside ?? undefined} onChange={(e) => onChange(Number(e.target.value))} />
      ) : param.widget === "number" ? (
        <input id={id} type="number" className="tf-input" min={min} max={max} step={step} value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? "" : Number(e.target.value))} />
      ) : <span>{String(value ?? "")}</span>}
      {error ? <p className="tf-bad" role="alert">{french(error)}</p> : param.help ? <p className="sj-hint"><span>{param.help}</span></p> : null}
    </div>
  );
}
