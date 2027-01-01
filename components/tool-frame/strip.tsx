"use client";

import type { ReactNode } from "react";
import { Play } from "lucide-react";

export type TakeTile = { id: string; label: string; meta: string; videoUrl?: string | null; imageUrl?: string | null; state?: { text: string; tone?: "warn" | "error" }; percent?: number; /** Its place in a choice of several takes. */ order?: number; disabled?: boolean };

/** The takes, newest first. Each render adds one; nothing is ever overwritten. */
export function Takes({ title = "Prises", empty = "Chaque rendu ajoute une prise ici. Rien n'est écrasé.", actions, takes, selectedId, onSelect }: {
  title?: string; empty?: string; actions?: ReactNode; takes: TakeTile[]; selectedId: string | null; onSelect: (id: string) => void;
}) {
  return (
    <div className="sj-takes">
      <div className="sj-takes__head"><span className="sj-takes__lead"><span className="sj-takes__title">{title}</span><span className="sj-takes__count">{takes.length}</span></span>{actions ? <span className="tf-row tf-row--wrap">{actions}</span> : null}</div>
      {takes.length === 0 ? <p className="sj-caption">{empty}</p> : (
        <div className="sj-takes__row" role="list">
          {takes.map((take) => (
            <div role="listitem" key={take.id} className="sj-takes__item">
              <button type="button" className={`sj-take${take.id === selectedId ? " is-selected" : ""}`} aria-pressed={take.order !== undefined ? take.order > 0 : take.id === selectedId} disabled={take.disabled} onClick={() => onSelect(take.id)}>
                <span className="sj-take__thumb">
                  {take.videoUrl ? <>
                    <video className="sj-take__img" src={take.videoUrl} preload="metadata" muted playsInline tabIndex={-1} aria-hidden="true" />
                    <span className="sj-take__play" aria-hidden="true"><Play size={14} fill="currentColor" /></span>
                  </> : take.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- private image of the signed-in administrator
                    <img className="sj-take__img" src={take.imageUrl} alt="" loading="lazy" decoding="async" />
                  ) : take.percent !== undefined ? (
                    <span className="sj-take__running"><span className="sj-spinner sj-spinner--22" aria-hidden="true" /><span>{take.state?.text}</span>
                      <span className="sj-take__bar"><span style={{ width: `${Math.round(take.percent)}%` }} /></span></span>
                  ) : <span className={`tf-take__state${take.state?.tone ? ` is-${take.state.tone}` : ""}`}>{take.state?.text}</span>}
                  {take.order ? <span className="tf-take__order">{take.order}</span> : null}
                </span>
                <span className="sj-take__label">{take.label}</span><span className="sj-take__where">{take.meta}</span>
              </button>
            </div>))}
        </div>)}
    </div>
  );
}

export type Moment = { from: number; to: number; title: string; text: string; tone: "on" | "off" | "third" | "silent" | "unclear" };

/** One colour per person, in the order of the script. */
export const personTone = (index: number) => (["on", "off", "third"] as const)[Math.max(0, index) % 3];

const clock = (s: number) => s.toLocaleString("fr-FR", { maximumFractionDigits: 1 });

/** What happens when, for a tool without a source clip: one block per moment of the script. */
export function ScriptTimeline({ moments, seconds, at, hint, onPick }: { moments: Moment[]; seconds: number; at: number | null; hint: string; onPick: (index: number) => void }) {
  const total = Math.max(seconds, ...moments.map((m) => m.to));
  // Short lines do not fit in their block: the one being said is written in full below.
  // The player stops a hair before the asked time.
  const now = at === null ? undefined : moments.findLast((m) => at + 0.05 >= m.from && at < m.to);
  const place = (s: number) => `${(Math.min(s, total) / total) * 100}%`;
  return (
    <div className="tf-timeline">
      <div className="tf-timeline__head"><strong>Déroulé</strong><span>{hint}</span></div>
      <div className="tf-timeline__track">
        {moments.map((m, i) => (
          <button key={`${m.from}-${i}`} type="button" className={`tf-seg is-${m.tone}`} style={{ left: place(m.from), width: place(Math.max(0, m.to - m.from)) }}
            title={`${clock(m.from)} à ${clock(m.to)} s : ${m.title}${m.text ? `, ${m.text}` : ""}`} aria-label={`${clock(m.from)} à ${clock(m.to)} secondes : ${m.title}. ${m.text}`} onClick={() => onPick(i)}>
            <b>{m.title}</b><span>{m.text}</span>
          </button>))}
        {at !== null ? <span className="tf-playhead" style={{ left: place(at) }} /> : null}
      </div>
      <div className="tf-timeline__ticks" aria-hidden="true">{[0, 1, 2, 3, 4].map((k) => <span key={k}>{clock((total * k) / 4)} s</span>)}</div>
      {at !== null ? <p className="tf-timeline__now">{now?.text ? <><b>{now.title}</b> {now.text}</> : "Silence"}</p> : null}
    </div>
  );
}
