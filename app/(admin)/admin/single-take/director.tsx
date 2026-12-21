"use client";

import { useMemo, useState } from "react";
import { Lightbulb, Loader2, Wand2 } from "lucide-react";
import type { TakeInputs } from "@/lib/single-take";
import { characters, directorNotes, offCamera, scriptLines, type DirectorNote, type DirectorReply } from "@/lib/single-take-director";

const quiet = "rounded-md border border-border px-3 py-1.5 text-sm disabled:opacity-50";
const input = "w-full min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm";

/** Level 1: free advice, computed in the page as the form changes. Never blocks anything. */
export function DirectorNotes({ form, onFix }: { form: TakeInputs; onFix: (patch: Partial<TakeInputs>) => void }) {
  const notes = useMemo(() => directorNotes(form), [form]);
  if (!form.script.trim()) return null;
  const fixes = notes.filter((n) => n.level === "fix").length;
  return (
    <details className="rounded-md border border-border p-3 text-sm" open={fixes > 0}>
      <summary className="flex cursor-pointer items-center gap-2 font-medium"><Lightbulb className="h-4 w-4" />
        Director&apos;s notes: {notes.length === 0 ? "the script follows the method" : `${fixes} to fix, ${notes.length - fixes} advice`} (optional)</summary>
      {notes.length > 0 && <NoteList notes={notes} onFix={onFix} />}
    </details>
  );
}

function NoteList({ notes, onFix }: { notes: DirectorNote[]; onFix?: (patch: Partial<TakeInputs>) => void }) {
  return (
    <ul className="mt-3 grid gap-2">
      {notes.map((n) => (
        <li key={n.id} className={`flex flex-wrap items-start justify-between gap-2 rounded-md border px-3 py-2 ${n.level === "fix" ? "border-amber-500/40 bg-amber-500/10" : "border-border"}`}>
          <span className="min-w-0 flex-1">{n.text}</span>
          {n.fix && onFix && <button type="button" className={quiet} onClick={() => onFix(n.fix!.patch)}>{n.fix.label}</button>}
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
    <details className="rounded-md border border-border p-3 text-sm">
      <summary className="flex cursor-pointer items-center gap-2 font-medium"><Wand2 className="h-4 w-4" /> Ask the director to rewrite the script (optional)</summary>
      <div className="mt-3 grid gap-3">
        <label className="grid gap-1"><span>What you want, in your own words (any language)</span>
          <textarea className={input} rows={3} maxLength={2000} value={wishes} onChange={(e) => setWishes(e.target.value)}
            placeholder="Vincent encaisse « Maman » en silence, regard fixe, puis se reprend ; Théo seul dit « Maman »." /></label>
        <p className="text-xs text-muted-foreground">Only the text of the form is sent (scene, script, notes of the images, names of the voices), never a file. Nothing is paid to a video provider and no take starts.</p>
        <button type="button" className={`${quiet} w-fit`} disabled={busy || waiting || (!form.script.trim() && !wishes.trim())} onClick={() => void send()}>
          {waiting ? <Loader2 className="h-4 w-4 animate-spin" aria-label="The director is writing" /> : reply ? "Ask again with my answers" : "Ask the director"}</button>
        {error && <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2">{error}</p>}

        {reply && (<>
          {reply.questions.length > 0 && (
            <div className="grid gap-2 rounded-md border border-sky-500/40 bg-sky-500/10 p-3"><span className="font-medium">The director asks</span>
              {reply.questions.map((q) => (
                <div key={q.question} className="grid gap-1"><span>{q.question}</span>
                  <div className="flex flex-wrap gap-2">
                    {q.options.map((o) => (
                      <button key={o} type="button" className={`${quiet} ${answers[q.question] === o ? "border-primary bg-primary/10" : ""}`} onClick={() => setAnswers((a) => ({ ...a, [q.question]: o }))}>{o}</button>))}
                  </div>
                  <input className={input} placeholder="Or your own answer" value={q.options.includes(answers[q.question] ?? "") ? "" : answers[q.question] ?? ""}
                    onChange={(e) => setAnswers((a) => ({ ...a, [q.question]: e.target.value }))} />
                </div>))}
              <p className="text-xs text-muted-foreground">Answer, then press &quot;Ask again with my answers&quot;. The proposal below is the director&apos;s best guess meanwhile.</p>
            </div>)}

          {(reply.dialogue.removed.length > 0 || reply.dialogue.added.length > 0) && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2"><span className="font-medium">The spoken lines changed.</span>
              {reply.dialogue.removed.length > 0 && <p>No longer said: {reply.dialogue.removed.map((l) => `"${l}"`).join(", ")}</p>}
              {reply.dialogue.added.length > 0 && <p>New: {reply.dialogue.added.map((l) => `"${l}"`).join(", ")}</p>}
            </div>)}

          {reply.changes.length > 0 && (
            <div className="grid gap-1"><span className="font-medium">What the director changed, and why</span>
              <ul className="list-disc pl-5">{reply.changes.map((c) => <li key={c.what}>{c.what}{c.why && <span className="text-muted-foreground">: {c.why}</span>}</li>)}</ul></div>)}

          <div className="grid gap-2 lg:grid-cols-2">
            <label className="grid gap-1"><span className="font-medium">Your script</span>
              <textarea className={`${input} font-mono text-xs`} rows={18} readOnly value={form.script} /></label>
            <label className="grid gap-1"><span className="font-medium">The director&apos;s proposal: edit it freely, keep only what you want</span>
              <textarea className={`${input} font-mono text-xs`} rows={18} value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
          </div>
          {reply.notes.some((n) => n.level === "fix") && <div><span className="font-medium">Still to check in the proposal</span><NoteList notes={reply.notes.filter((n) => n.level === "fix")} /></div>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={quiet} disabled={!draft.trim()} onClick={() => { onUse(draft); setReply(null); }}>Use this script</button>
            <button type="button" className={quiet} onClick={() => setReply(null)}>Keep mine</button>
            <span className="text-xs text-muted-foreground">{reply.model}{reply.tokens !== null && ` · ${reply.tokens} tokens`}</span>
          </div>
        </>)}
      </div>
    </details>
  );
}

/** Level 3: everything that will be sent, to read before paying. Advice only: the pay button stays where it is. */
export function TakeReview({ inputs, prompt }: { inputs: TakeInputs; prompt: string }) {
  const names = characters(inputs);
  const off = offCamera(inputs);
  const lines = scriptLines(inputs.script, names);
  const voiceOf = (name: string | null) => (name ? inputs.voices.findIndex((v) => v.name.trim().toLowerCase() === name.toLowerCase()) : -1);
  return (
    <details className="rounded-md border border-border p-3 text-sm" open>
      <summary className="cursor-pointer font-medium">Read before paying: who says what, the files and the full prompt</summary>
      <div className="mt-3 grid gap-4">
        {lines.length > 0 && (
          <div className="overflow-x-auto"><table className="w-full text-left text-xs">
            <thead><tr className="text-muted-foreground"><th className="py-1 pr-3">When</th><th className="py-1 pr-3">Who speaks</th><th className="py-1 pr-3">Voice</th><th className="py-1">Line</th></tr></thead>
            <tbody>{lines.map((l, n) => {
              const v = voiceOf(l.speaker);
              return (
                <tr key={n} className={`border-t border-border ${!l.speaker || l.unclear ? "bg-amber-500/10" : ""}`}>
                  <td className="py-1 pr-3 whitespace-nowrap">{l.moment || "start"}</td>
                  <td className="py-1 pr-3 whitespace-nowrap">{l.speaker && !l.unclear ? `${l.speaker}${off && l.speaker === off ? " (off camera)" : ""}` : "unclear"}</td>
                  <td className="py-1 pr-3 whitespace-nowrap">{inputs.mode !== "references" ? "invented" : v >= 0 ? `Audio${v + 1}` : "none"}</td>
                  <td className="py-1">&quot;{l.text}&quot;</td>
                </tr>);
            })}</tbody>
          </table></div>)}
        {inputs.mode === "references" && (
          <div className="grid gap-2"><span className="font-medium">Files</span>
            <div className="flex flex-wrap gap-3">
              {inputs.images.map((im, n) => (
                <figure key={im.url} className="grid w-40 gap-1">
                  {/* eslint-disable-next-line @next/next/no-img-element -- previewed only */}
                  <img src={im.url} alt="" className="max-h-28 rounded-md object-cover" />
                  <figcaption className="text-xs text-muted-foreground"><b>Image{n + 1}</b>: {im.note}</figcaption>
                </figure>))}
            </div>
            {inputs.voices.map((v, n) => <p key={v.url} className="text-xs"><b>Audio{n + 1}</b>: voice of {v.name} ({v.seconds} s)</p>)}
            {inputs.videos.map((v, n) => <p key={v.url} className="text-xs"><b>Video{n + 1}</b> ({v.seconds.toFixed(1)} s): {v.note}</p>)}
          </div>)}
        <div className="grid gap-1"><span className="font-medium">Full prompt sent ({prompt.length} characters)</span>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md bg-muted/40 p-3 text-xs">{prompt}</pre></div>
      </div>
    </details>
  );
}
