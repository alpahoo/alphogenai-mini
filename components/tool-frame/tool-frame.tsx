"use client";

import { useState, type ComponentType, type ReactNode, type Ref } from "react";
import { ChevronDown, Info, SlidersHorizontal, Upload } from "lucide-react";
import TheirButton from "@/vendor/simplijutsu/src/editor/components/Button.jsx";
import TheirSegmented from "@/vendor/simplijutsu/src/editor/components/Segmented.jsx";
import "@/vendor/simplijutsu/src/editor/tokens.css";
import "@/vendor/simplijutsu/src/editor/editor.css";
import "@/vendor/simplijutsu/src/host/slots.css";
import "@/components/simplijutsu/studio.css";
import "./tool-frame.css";

// Their files are plain JavaScript: a default of `null` would be read as "always null".
export const Button = TheirButton as ComponentType<{
  kind?: "main" | "secondary" | "quiet" | "icon"; icon?: ReactNode; disabled?: boolean; loading?: boolean; ariaLabel?: string; className?: string; onClick: () => void; children?: ReactNode;
}>;
export const Segmented = TheirSegmented as unknown as <T extends string>(props: {
  options: { id: T; label: string }[]; value: T; onChange: (id: T) => void; ariaLabel: string; size?: 26 | 30; disabled?: boolean;
}) => ReactNode;

/**
 * The page of a tool, as in Studio Remplacer: settings on the left with the price and the button under them,
 * the result in the middle, the timeline and the takes below. On a phone, the result comes first.
 */
export function ToolFrame({ title, tagline, inputs, foot, bar, children, strip, stageRef }: {
  title: string; tagline: string; inputs: ReactNode; foot: ReactNode; bar?: ReactNode; children: ReactNode; strip?: ReactNode; stageRef?: Ref<HTMLElement>;
}) {
  return (
    <div className="sj-page tf-page dark">
      <div className="sj-studio">
        <div className="sj-body">
          <aside className="sj-panel" aria-label="Réglages">
            <header className="sj-panel__header"><h1 className="sj-panel__title">{title}</h1><span className="sj-panel__tagline" title={tagline}>{tagline}</span></header>
            <div className="sj-panel__scroll"><div className="sj-panel__body"><div className="sj-panel__inputs">{inputs}</div></div></div>
            <div className="sj-panel__foot">{foot}</div>
          </aside>
          <section className="sj-stage" aria-label="Résultat" ref={stageRef}>
            <div className="sj-stage__bar tf-bar">{bar}</div>
            <div className="sj-stage__col">{children}{strip ? <div className="tf-strip">{strip}</div> : null}</div>
          </section>
        </div>
      </div>
    </div>
  );
}

/** One numbered step of the settings. */
export function Step({ n, title, actions, children }: { n?: number; title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="sj-step" aria-label={title}>
      <div className="sj-step__head"><h2 className="sj-step__title">{n ? `${n}. ` : ""}{title}</h2>{actions}</div>
      {children}
    </section>
  );
}

export const Hint = ({ children }: { children: ReactNode }) => <p className="sj-hint"><span>{children}</span></p>;

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="tf-field"><span className="tf-field__label">{label}</span>{children}</label>;
}

export function FileButton({ label, text = "Choisir", accept, disabled, onFile }: { label: string; text?: string; accept: string; disabled: boolean; onFile: (file: File) => void }) {
  return (
    <label className="sj-btn sj-btn--secondary tf-file" style={{ flex: "none" }}><Upload size={14} aria-hidden="true" /> {text}
      <input type="file" accept={accept} aria-label={label} disabled={disabled}
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onFile(file); }} />
    </label>
  );
}

/** Why the button is not available, or what the price covers: always in words, under the button. */
export function Reason({ warn = false, children }: { warn?: boolean; children: ReactNode }) {
  return <p className={`sj-reason${warn ? " sj-reason--warn" : ""}`} role={warn ? "status" : undefined}><Info size={14} aria-hidden="true" /><span>{children}</span></p>;
}

export function Note({ tone = "warn", children }: { tone?: "warn" | "error"; children: ReactNode }) {
  return <p role={tone === "error" ? "alert" : "status"} className={`tf-note tf-note--${tone}`}>{children}</p>;
}

/** Advanced settings: folded, with what is chosen readable on the closed line. */
export function Fold({ label, summary, children }: { label: string; summary: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`sj-fold${open ? " is-open" : ""}`}>
      <button type="button" className="sj-fold__head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <SlidersHorizontal className="sj-fold__icon" size={14} aria-hidden="true" /><span className="sj-fold__label">{label}</span>
        <span className="sj-fold__summary">{summary}</span><ChevronDown className="sj-fold__chev" size={14} aria-hidden="true" />
      </button>
      <div className="sj-fold__body"><div className="sj-fold__inner">{children}</div></div>
    </div>
  );
}
