const MIN_THUMB = 24;

/** The overlay scrollbar thumb for a scroll area, or null when nothing scrolls. */
export function thumbFor(scrollTop, scrollHeight, clientHeight) {
  if (!(scrollHeight > clientHeight) || clientHeight <= 0) return null;
  const height = Math.max(MIN_THUMB, Math.round((clientHeight / scrollHeight) * clientHeight));
  const room = clientHeight - height;
  const maxTop = scrollHeight - clientHeight;
  const top = Math.round(room * Math.min(1, Math.max(0, scrollTop / maxTop)));
  return { top, height };
}
