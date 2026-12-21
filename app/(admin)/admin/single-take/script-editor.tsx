"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import Document from "@tiptap/extension-document";
import Paragraph from "@tiptap/extension-paragraph";
import Text from "@tiptap/extension-text";
import Mention from "@tiptap/extension-mention";
import { UndoRedo } from "@tiptap/extensions";
import type { SuggestionKeyDownProps, SuggestionProps } from "@tiptap/suggestion";
import { KIND_LABEL, fold, shotsWithImage, type BibleEntry } from "@/lib/single-take-library";
import { docToScript, scriptToDoc, type DocNode } from "@/lib/single-take-script-doc";

type Menu = { items: BibleEntry[]; index: number; rect: DOMRect | null; pick: (e: BibleEntry) => void };

const CHIP = "inline-flex items-center gap-1 rounded-md border px-1.5 py-px align-middle font-sans text-xs";

/**
 * The script, with each "@name" shown as a chip and the thumbnail of its reference.
 * Type "@" to pick a reference of the bible. The value stays plain text with "@name".
 */
export function ScriptEditor({ value, onChange, entries, placeholder, label }: {
  value: string; onChange: (script: string) => void; entries: BibleEntry[]; placeholder: string; label: string;
}) {
  const known = useRef(entries);
  known.current = entries;
  const change = useRef(onChange);
  change.current = onChange;
  const [menu, setMenu] = useState<Menu | null>(null);
  const menuRef = useRef<Menu | null>(null);
  menuRef.current = menu;

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      Document, Paragraph, Text, UndoRedo,
      Mention.configure({
        renderText: ({ node }) => `@${node.attrs.id}`,
        renderHTML: ({ node }) => {
          const id = String(node.attrs.id ?? "");
          const entry = known.current.find((e) => fold(e.name) === fold(id));
          const thumb = entry && shotsWithImage(entry).find((s) => !s.skip)?.url;
          const attrs = { "data-type": "mention", "data-id": id, title: entry ? `${entry.name} (${KIND_LABEL[entry.kind]})` : "Not in the bible" };
          if (!entry) return ["span", { ...attrs, class: `${CHIP} border-amber-500/60 bg-amber-500/15 text-amber-300` }, `@${id}`];
          return ["span", { ...attrs, class: `${CHIP} border-primary/50 bg-primary/15` },
            thumb ? ["img", { src: thumb, alt: "", class: "h-5 w-5 rounded object-cover" }] : ["span", { class: "flex h-5 w-5 items-center justify-center rounded bg-muted text-[10px]" }, "?"],
            entry.name];
        },
        suggestion: {
          char: "@",
          allowSpaces: false,
          items: ({ query }) => known.current.filter((e) => fold(e.name).includes(fold(query))).slice(0, 8),
          command: ({ editor: ed, range, props }) => {
            ed.chain().focus().insertContentAt(range, [{ type: "mention", attrs: { id: props.id, label: null } }, { type: "text", text: " " }]).run();
          },
          render: () => ({
            onStart: (p: SuggestionProps<BibleEntry>) => setMenu({ items: p.items, index: 0, rect: p.clientRect?.() ?? null, pick: (e) => p.command({ id: e.name }) }),
            onUpdate: (p: SuggestionProps<BibleEntry>) => setMenu({ items: p.items, index: 0, rect: p.clientRect?.() ?? null, pick: (e) => p.command({ id: e.name }) }),
            onKeyDown: ({ event }: SuggestionKeyDownProps) => {
              const m = menuRef.current;
              if (!m || m.items.length === 0) return false;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                const step = event.key === "ArrowDown" ? 1 : -1;
                setMenu({ ...m, index: (m.index + step + m.items.length) % m.items.length });
                return true;
              }
              if (event.key === "Enter" || event.key === "Tab") { m.pick(m.items[m.index]); return true; }
              if (event.key === "Escape") { setMenu(null); return true; }
              return false;
            },
            onExit: () => setMenu(null),
          }),
        },
      }),
    ],
    content: scriptToDoc(value),
    editorProps: {
      attributes: {
        "aria-label": label, role: "textbox", "aria-multiline": "true", spellcheck: "false",
        class: "min-h-[18rem] w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm leading-7 outline-none focus:ring-2 focus:ring-primary",
      },
    },
    onUpdate: ({ editor: ed }) => change.current(docToScript(ed.getJSON() as DocNode)),
  });

  // Changes made outside (the director, a fix, a take used again) replace the text.
  useEffect(() => {
    if (editor && !editor.isDestroyed && docToScript(editor.getJSON() as DocNode) !== value) {
      editor.commands.setContent(scriptToDoc(value), { emitUpdate: false });
    }
  }, [editor, value]);

  // A new name or image in the bible redraws the chips.
  const look = useMemo(() => entries.map((e) => `${e.name}:${shotsWithImage(e).find((s) => !s.skip)?.url ?? ""}`).join("|"), [entries]);
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const { from, to } = editor.state.selection;
    editor.commands.setContent(editor.getJSON(), { emitUpdate: false });
    const size = editor.state.doc.content.size;
    editor.commands.setTextSelection({ from: Math.min(from, size), to: Math.min(to, size) });
  }, [editor, look]);

  return (
    <div className="relative">
      {!value && <pre aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap px-3 py-2 font-mono text-sm leading-7 text-muted-foreground">{placeholder}</pre>}
      <EditorContent editor={editor} />
      {!editor && <textarea className="min-h-[18rem] w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />}
      {menu && menu.rect && (
        <ul role="listbox" aria-label="References of the bible" className="fixed z-50 grid max-h-72 w-72 gap-0.5 overflow-auto rounded-md border border-border bg-popover p-1 text-sm shadow-lg"
          style={{ top: menu.rect.bottom + 6, left: Math.min(menu.rect.left, (typeof window === "undefined" ? 1200 : window.innerWidth) - 300) }}>
          {menu.items.length === 0
            ? <li className="px-2 py-1.5 text-muted-foreground">No reference with this name: add it to the bible.</li>
            : menu.items.map((e, n) => {
              const thumb = shotsWithImage(e).find((s) => !s.skip)?.url;
              return (
                <li key={e.id} role="option" aria-selected={n === menu.index}>
                  <button type="button" className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${n === menu.index ? "bg-primary/15" : "hover:bg-muted"}`}
                    onMouseDown={(ev) => { ev.preventDefault(); menu.pick(e); }}>
                    {/* eslint-disable-next-line @next/next/no-img-element -- previewed only */}
                    {thumb ? <img src={thumb} alt="" className="h-8 w-8 rounded object-cover" /> : <span className="flex h-8 w-8 items-center justify-center rounded bg-muted text-xs">?</span>}
                    <span className="grid"><span className="font-medium">{e.name}</span><span className="text-xs text-muted-foreground">{KIND_LABEL[e.kind]} · {shotsWithImage(e).length} image{shotsWithImage(e).length === 1 ? "" : "s"}</span></span>
                  </button>
                </li>);
            })}
        </ul>)}
    </div>
  );
}
