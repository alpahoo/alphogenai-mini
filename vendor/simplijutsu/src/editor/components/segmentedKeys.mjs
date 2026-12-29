// Arrow key movement for a radio group: Left and Up go back, Right and Down go forward,
// both ends wrap. Returns the new index, or null when the key does not move the choice.
export function nextIndex(count, index, key) {
  if (!(count > 0)) return null;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (index + 1) % count;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (index - 1 + count) % count;
  return null;
}
