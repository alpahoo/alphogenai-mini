// A prompting guide (guides/*.md) read into the few blocks the guide panel draws:
// headings, paragraphs and bullet lists, with `inline code` kept apart. Front matter
// is dropped. Only what the guides use; anything else reads as a paragraph.

/** A line of text split into plain and `code` parts. */
export function inlineParts(text) {
  const parts = [];
  const re = /`([^`]+)`/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > at) parts.push({ code: false, text: text.slice(at, m.index) });
    parts.push({ code: true, text: m[1] });
    at = m.index + m[0].length;
  }
  if (at < text.length || parts.length === 0) parts.push({ code: false, text: text.slice(at) });
  return parts;
}

const withoutFrontMatter = (md) => md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');

/**
 * @param {string} md
 * @returns {Array<{type: 'h1'|'h2'|'h3'|'p', parts: Array<{code: boolean, text: string}>} | {type: 'ul', items: Array<Array<{code: boolean, text: string}>>}>}
 */
export function guideBlocks(md) {
  const blocks = [];
  let paragraph = [];
  let list = null;

  const endParagraph = () => {
    if (paragraph.length) blocks.push({ type: 'p', parts: inlineParts(paragraph.join(' ')) });
    paragraph = [];
  };
  const endList = () => {
    if (list) blocks.push({ type: 'ul', items: list });
    list = null;
  };

  for (const raw of withoutFrontMatter(String(md ?? '')).split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (!line) {
      endParagraph();
      endList();
    } else if (heading) {
      endParagraph();
      endList();
      blocks.push({ type: `h${heading[1].length}`, parts: inlineParts(heading[2]) });
    } else if (bullet) {
      endParagraph();
      list = list ?? [];
      list.push(inlineParts(bullet[1]));
    } else {
      endList();
      paragraph.push(line);
    }
  }
  endParagraph();
  endList();
  return blocks;
}
