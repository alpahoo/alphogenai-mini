// Arrow key movement inside a menu: Down and Up move and wrap, Home and End jump.
// `index` is the focused item, -1 when none is. Returns the new index, or null when the
// key does not move focus.
export function nextMenuIndex(count, index, key) {
  if (!(count > 0)) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === 'ArrowDown') return index < 0 ? 0 : (index + 1) % count;
  if (key === 'ArrowUp') return index < 0 ? count - 1 : (index - 1 + count) % count;
  return null;
}
