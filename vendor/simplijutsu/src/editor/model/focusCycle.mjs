// Tab inside a modal dialog: the focus wraps instead of leaving. `index` is the focused
// item among `count` (-1 when focus is outside them). Returns the index to focus, or
// null when there is nothing to focus.
export function nextTrapIndex(count, index, shift) {
  if (!(count > 0)) return null;
  if (index < 0) return shift ? count - 1 : 0;
  return shift ? (index - 1 + count) % count : (index + 1) % count;
}
