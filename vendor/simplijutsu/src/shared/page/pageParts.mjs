// The page's own parts that need neither SimpliGen nor ComfyUI: design tokens on a style,
// the host in the language shown now, the guide panel's open guide, closing the page, and
// the one line a page that could not open shows. Both hosts draw the page with these.

/**
 * Writes SimpliGen's design tokens (AppInfo.theme: custom property name to value) on a
 * style declaration, `document.documentElement.style` in the page. Only `--` names with
 * string values are written.
 * @param {Record<string, string>|null|undefined} theme
 * @param {{setProperty: (name: string, value: string) => void}|null|undefined} style
 */
export function applyTheme(theme, style) {
  if (!theme || typeof theme !== 'object' || !style) return;
  for (const [name, value] of Object.entries(theme)) {
    if (name.startsWith('--') && typeof value === 'string') style.setProperty(name, value);
  }
}


/**
 * The host the editor sees, for the language shown now: a new object (the editor reads a
 * new host as a language change) whose `t` reads the translator, with every other member
 * the host's own, so no store, run or session is made again.
 * @template {object} H
 * @param {H} host
 * @param {{t: Function}} translator
 * @returns {H}
 */
export function hostInLanguage(host, translator) {
  return { ...host, t: (key, fallback, vars) => translator.t(key, fallback, vars) };
}


/** The guide the panel shows (its Markdown), or null when closed. A small external store. */
export function createGuidePanel() {
  const listeners = new Set();
  let text = null;
  const publish = (next) => {
    text = next;
    for (const fn of [...listeners]) fn();
  };
  return {
    open: (guide) => publish(typeof guide === 'string' && guide ? guide : null),
    close: () => publish(null),
    getSnapshot: () => text,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}


/**
 * The page is closing: unmount the studio first, so a delete still waiting for its undo
 * is committed by the editor's own cleanup while the host still answers, then let the
 * host go (it stops listening and writes a waiting session save).
 * @param {{root: {unmount: () => void}, host: {dispose: () => void}}} deps
 */
export function closePage({ root, host }) {
  try {
    root.unmount();
  } catch (error) {
    console.error('SimpliJutsu: unmounting the page failed', error);
  }
  host.dispose();
}


/** The one line a page that could not open shows. */
export const FATAL_FALLBACK = 'SimpliJutsu could not open. Close it and open it again.';

/** The fatal line in the translator's language, or English without one. */
export const fatalLine = (translator) => (translator ? translator.t('page.couldNotOpen', FATAL_FALLBACK) : FATAL_FALLBACK);

/**
 * A page that could not start: one plain line in place of the page (no React, which may
 * be what failed), and SimpliGen is told the page is ready so its loading veil lifts.
 * @param {{container: Element|null, translator?: {t: Function}, ready: () => void}} deps
 */
export function showFatal({ container, translator, ready }) {
  try {
    if (container) {
      const line = container.ownerDocument.createElement('p');
      line.className = 'sj-fatal';
      line.setAttribute('role', 'alert');
      line.textContent = fatalLine(translator);
      container.replaceChildren(line);
    }
  } finally {
    ready();
  }
}
