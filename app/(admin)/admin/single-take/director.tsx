"use client";

import { useMemo, useState } from "react";
import { Lightbulb, Wand2 } from "lucide-react";
import { Button, Note } from "@/components/tool-frame/tool-frame";
import type { TakeInputs } from "@/lib/single-take";
import { characters, directorNotes, offCamera, scriptLines, type DirectorNote, type DirectorReply } from "@/lib/single-take-director";

/** Level 1: free advice, computed in the page as the form changes. Never blocks anything. */
export function DirectorNotes({ form, onFix }: { form: TakeInputs; onFix: (patch: Partial<TakeInputs>) => void }) {
  const notes = useMemo(() => directorNotes(form), [form]);
  if (!form.script.trim()) return null;
  const fixes = notes.filter((n) => n.level === "fix").length;
  return (
    <section>
      <h3><Lightbulb size={15} className="mr-1 inline" aria-hidden="true" /> Notes du réalisateur : {notes.length === 0 ? "le script suit la méthode" : `${fixes} à corriger, ${notes.length - fixes} conseil${notes.length - fixes > 1 ? "s" : ""}`}</h3>
      {notes.length > 0 && <NoteList notes={notes} onFix={onFix} />}
    </section>
  );
}

function NoteList({ notes, onFix }: { notes: DirectorNote[]; onFix?: (patch: Partial<TakeInputs>) => void }) {
  return (
    <ul>
      {notes.map((n) => (
        <li key={n.id} className={`tf-item tf-note${n.level === "fix" ? " tf-note--warn" : ""}`}>
          <span>{n.text}</span>
          {n.fix && onFix && <span><Button onClick={() => onFix(n.fix!.patch)}>{n.fix.label}</Button></span>}
        </li>))}
    </ul>
  );
}

type Reply = DirectorReply & { model: string; tokens: number | null };

/** Level 2: the director (language model) rewrites the script. Its proposal replaces nothing until it is accepted. */
export function DirectorPanel({ form, ask, onUse, busy }: {
  form: TakeInputs; busy: boolean;
  ask: (body: Record<string, unknown>) => Promise<Reply>;
  onUse: (script: string) => void;
}) {
  const [wishes, setWishes] = useState("");
  const [reply, setReply] = useState<Reply | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setWaiting(true); setError(null);
    try {
      const take = { ...form, images: form.images.map((i) => ({ note: i.note })), videos: form.videos.map((v) => ({ note: v.note })), voices: form.voices.map((v) => ({ name: v.name })) };
      const answered = Object.entries(answers).filter(([, a]) => a.trim()).map(([question, answer]) => ({ question, answer }));
      const r = await ask({ action: "direct", take, wishes, answers: answered });
      setReply(r); setDraft(r.script); setAnswers({});
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setWaiting(false); }
  };

  return (
    <section className="grid gap-3">
      <h3 style={{ margin: 0 }}><Wand2 size={15} className="mr-1 inline" aria-hidden="true" /> Demander au réalisateur de réécrire le script (facultatif)</h3>
      <label className="tf-field"><span>Ce que vous voulez, avec vos mots</span>
        <textarea className="tf-input" rows={3} maxLength={2000} value={wishes} onChange={(e) => setWishes(e.target.value)}
          placeholder="Vincent encaisse « Maman » en silence, regard fixe, puis se reprend ; Théo seul dit « Maman »." /></label>
      <p className="tf-muted tf-small">Seul le texte est envoyé (scène, script, notes des images, noms des voix), jamais un fichier. Aucun fournisseur vidéo n&apos;est payé et aucune prise ne démarre.</p>
      <div><Button loading={waiting} disabled={busy || (!form.script.trim() && !wishes.trim())} onClick={() => void send()}>{waiting ? "Le réalisateur écrit" : reply ? "Redemander avec mes réponses" : "Demander au réalisateur"}</Button></div>
      {error && <Note tone="error">{error}</Note>}

      {reply && (<>
        {reply.questions.length > 0 && (
          <div className="tf-item"><h3 style={{ margin: 0 }}>Le réalisateur demande</h3>
            {reply.questions.map((q) => (
              <div key={q.question} className="grid gap-2"><span>{q.question}</span>
                <div className="tf-row tf-row--wrap">
                  {q.options.map((o) => (
                    <button key={o} type="button" aria-pressed={answers[q.question] === o} className="sj-btn sj-btn--secondary" style={answers[q.question] === o ? { boxShadow: "inset 0 0 0 2px var(--sj-accent-fill)" } : undefined}
                      onClick={() => setAnswers((a) => ({ ...a, [q.question]: o }))}>{o}</button>))}
                </div>
                <input className="tf-input" aria-label={`Votre réponse : ${q.question}`} placeholder="Ou votre propre réponse" value={q.options.includes(answers[q.question] ?? "") ? "" : answers[q.question] ?? ""}
                  onChange={(e) => setAnswers((a) => ({ ...a, [q.question]: e.target.value }))} />
              </div>))}
            <p className="tf-muted tf-small">Répondez, puis appuyez sur « Redemander avec mes réponses ». En attendant, la proposition ci-dessous est sa meilleure idée.</p>
          </div>)}

        {(reply.dialogue.removed.length > 0 || reply.dialogue.added.length > 0) && (
          <div className="tf-note tf-note--warn"><strong>Les répliques ont changé.</strong>
            {reply.dialogue.removed.length > 0 && <p>Ne sont plus dites : {reply.dialogue.removed.map((l) => `« ${l} »`).join(", ")}</p>}
            {reply.dialogue.added.length > 0 && <p>Nouvelles : {reply.dialogue.added.map((l) => `« ${l} »`).join(", ")}</p>}
          </div>)}

        {reply.changes.length > 0 && (
          <div><h3>Ce qu&apos;il a changé, et pourquoi</h3>
            <ul>{reply.changes.map((c) => <li key={c.what}>{c.what}{c.why && <span className="tf-muted"> : {c.why}</span>}</li>)}</ul></div>)}

        <div className="grid gap-3 xl:grid-cols-2">
          <label className="tf-field"><span className="tf-field__label">Votre script</span>
            <textarea className="tf-input tf-input--mono" rows={18} readOnly value={form.script} /></label>
          <label className="tf-field"><span className="tf-field__label">Sa proposition : modifiez-la librement</span>
            <textarea className="tf-input tf-input--mono" rows={18} value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
        </div>
        {reply.notes.some((n) => n.level === "fix") && <div><h3>Encore à vérifier dans la proposition</h3><NoteList notes={reply.notes.filter((n) => n.level === "fix")} /></div>}
        <div className="tf-row tf-row--wrap">
          <Button disabled={!draft.trim()} onClick={() => { onUse(draft); setReply(null); }}>Prendre ce script</Button>
          <Button kind="quiet" onClick={() => setReply(null)}>Garder le mien</Button>
          <span className="tf-muted tf-small">{reply.model}{reply.tokens !== null && ` · ${reply.tokens} jetons`}</span>
        </div>
      </>)}
    </section>
  );
}

/** Level 3: everything that will be sent, to read before paying. Advice only: the pay button stays where it is. */
export function TakeReview({ inputs, prompt }: { inputs: TakeInputs; prompt: string }) {
  const names = characters(inputs);
  const off = offCamera(inputs);
  const lines = scriptLines(inputs.script, names);
  const voiceOf = (name: string | null) => (name ? inputs.voices.findIndex((v) => v.name.trim().toLowerCase() === name.toLowerCase()) : -1);
  return (<>
    {lines.length > 0 && (
      <section><h3>Qui dit quoi</h3>
        <div className="overflow-x-auto"><table className="tf-table">
          <thead><tr><th>Quand</th><th>Qui parle</th><th>Voix</th><th>Réplique</th></tr></thead>
          <tbody>{lines.map((l, n) => {
            const v = voiceOf(l.speaker);
            return (
              <tr key={n} className={!l.speaker || l.unclear ? "is-unclear" : ""}>
                <td className="whitespace-nowrap">{l.moment || "début"}</td>
                <td>{l.speaker && !l.unclear ? `${l.speaker}${off && l.speaker === off ? " (hors champ)" : ""}` : "pas clair"}</td>
                <td className="whitespace-nowrap">{inputs.mode !== "references" ? "inventée" : v >= 0 ? `Audio${v + 1}` : "aucune"}</td>
                <td>« {l.text} »</td>
              </tr>);
          })}</tbody>
        </table></div>
      </section>)}
    {inputs.mode === "references" && (
      <section><h3>Fichiers envoyés</h3>
        <div className="tf-files">
          {inputs.images.map((im, n) => (
            <figure key={im.url}>
              {/* eslint-disable-next-line @next/next/no-img-element -- previewed only */}
              <img src={im.url} alt="" className="tf-thumb" />
              <figcaption className="tf-small tf-muted"><b>Image{n + 1}</b> : {im.note}</figcaption>
            </figure>))}
        </div>
        {inputs.voices.map((v, n) => <p key={v.url} className="tf-small"><b>Audio{n + 1}</b> : voix de {v.name} ({v.seconds} s)</p>)}
        {inputs.videos.map((v, n) => <p key={v.url} className="tf-small"><b>Video{n + 1}</b> ({v.seconds.toFixed(1)} s) : {v.note}</p>)}
      </section>)}
    <section><h3>Ce que le modèle reçoit ({prompt.length} caractères)</h3><pre className="tf-pre" tabIndex={0}>{prompt}</pre></section>
  </>);
}
