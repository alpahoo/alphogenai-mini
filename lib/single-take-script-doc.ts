/**
 * The script editor shows each "@name" as a chip with the thumbnail of its reference (like Runway's
 * mentions), but the script stays plain text: what the server, the director and the stored takes read.
 * These two functions turn one into the other, and back without any change.
 */
import { MENTION, unquoted } from "./single-take-library";

export interface DocNode { type: string; attrs?: Record<string, unknown>; text?: string; content?: DocNode[] }

/** One paragraph per line. "@name" outside the spoken words becomes a mention node. */
export function scriptToDoc(script: string): DocNode {
  const lines = script.split("\n");
  return {
    type: "doc",
    content: lines.map((line) => {
      const content: DocNode[] = [];
      const plain = unquoted(line);
      let from = 0;
      for (const m of plain.matchAll(MENTION)) {
        if (m.index > from) content.push({ type: "text", text: line.slice(from, m.index) });
        content.push({ type: "mention", attrs: { id: line.slice(m.index + 1, m.index + m[0].length), label: null } });
        from = m.index + m[0].length;
      }
      if (from < line.length) content.push({ type: "text", text: line.slice(from) });
      return content.length ? { type: "paragraph", content } : { type: "paragraph" };
    }),
  };
}

const inline = (node: DocNode): string => {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "mention") return `@${String(node.attrs?.id ?? "")}`;
  if (node.type === "hardBreak") return "\n";
  return (node.content ?? []).map(inline).join("");
};

export function docToScript(doc: DocNode): string {
  return (doc.content ?? []).map(inline).join("\n");
}
