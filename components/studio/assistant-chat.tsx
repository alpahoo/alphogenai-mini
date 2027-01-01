"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, MessageSquare } from "lucide-react";
import { Button } from "@/components/tool-frame/tool-frame";
import { french } from "@/lib/studio/french";
import { useAssistantChat } from "./use-assistant-chat";
import type { StudioState } from "./use-studio";

/** Conversation with the assistant: it explains the settings and proposes changes. It cannot start a creation. */
export function AssistantChat({ s }: { s: StudioState }) {
  const chat = useAssistantChat(s);
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const enabled = !!chat.readiness?.enabled;
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [chat.entries.length, chat.pending]);
  const submit = async () => { if (await chat.send(draft)) setDraft(""); };

  return (
    <div className={`sj-fold${open ? " is-open" : ""}`}>
      <button type="button" className="sj-fold__head" aria-expanded={open}
        onClick={() => { if (open) chat.reset(); setOpen(!open); }}>
        <MessageSquare className="sj-fold__icon" size={14} aria-hidden="true" /><span className="sj-fold__label">Assistant</span>
        <span className="sj-fold__summary">{chat.readiness === null ? "…" : enabled ? "aide aux réglages" : "indisponible"}</span><ChevronDown className="sj-fold__chev" size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="sj-fold__inner" style={{ margin: 0, paddingBottom: 10 }}>
          {!enabled ? <p className="tf-muted tf-small">{chat.readiness?.reason ? french(chat.readiness.reason) : "Vérification de l'assistant…"}</p> : (<>
            <div ref={list} className="tf-chat" aria-live="polite">
              {chat.entries.length === 0 && <p className="tf-muted tf-small">Décrivez ce que vous voulez, en français. L&apos;assistant propose une description et des réglages ; c&apos;est vous qui les appliquez. Il ne lance jamais de création.</p>}
              {chat.entries.map((e) => <div key={e.id} className={`tf-bubble${e.role === "user" ? " is-mine" : ""}`}><p>{e.content}</p>{e.note && <p className="tf-muted tf-small">{french(e.note)}</p>}</div>)}
              {chat.pending && <p className="tf-muted tf-small">Réflexion en cours…</p>}
            </div>
            {chat.error && <p role="alert" className="tf-bad">{french(chat.error)}</p>}
            {chat.full && <p className="tf-muted tf-small">Cette conversation est trop longue : commencez-en une autre.</p>}
            <textarea className="tf-input" rows={2} aria-label="Message à l'assistant" value={draft} maxLength={chat.maxChars} disabled={chat.pending || chat.full} placeholder="Votre demande…"
              onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void submit(); } }} />
            <div className="tf-row">
              <Button loading={chat.pending} disabled={chat.full || !draft.trim()} onClick={() => void submit()}>Envoyer</Button>
              <Button kind="quiet" disabled={chat.pending || chat.entries.length === 0} onClick={chat.reset}>Recommencer</Button>
            </div>
          </>)}
        </div>)}
    </div>
  );
}
