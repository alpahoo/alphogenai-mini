import React from 'react';
import { nextIndex } from './segmentedKeys.mjs';

export { nextIndex };

// One radio group for every "pick one" control in the studio: the mode switch, size,
// quality and Compare / Take only. options: [{ id, label }]. size: segment height in px
// (30 in the panel, 26 in rows and over the video). tone: 'panel' (track on the canvas
// colour) or 'video' (translucent track for use over the player). Only the checked
// radio is in the tab order; the arrow keys move and select, and wrap.
export default function Segmented({
  options,
  value,
  onChange,
  ariaLabel,
  size = 30,
  disabled = false,
  tone = 'panel',
  className = '',
}) {
  const refs = React.useRef([]);
  const checkedIndex = options.findIndex((o) => o.id === value);
  const tabbable = checkedIndex >= 0 ? checkedIndex : 0;

  const onKeyDown = (e, index) => {
    const to = nextIndex(options.length, index, e.key);
    if (to === null) return;
    e.preventDefault();
    refs.current[to]?.focus();
    if (options[to].id !== value) onChange?.(options[to].id);
  };

  const cls = ['sj-segmented', `sj-segmented--${tone}`, `sj-segmented--h${size}`, disabled ? 'is-disabled' : '', className]
    .filter(Boolean).join(' ');

  return (
    <div className={cls} role="radiogroup" aria-label={ariaLabel} aria-disabled={disabled || undefined}>
      {options.map((o, i) => {
        const checked = o.id === value;
        return (
          <button
            key={o.id}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={i === tabbable ? 0 : -1}
            disabled={disabled}
            className={`sj-segmented__btn${checked ? ' is-active' : ''}`}
            onKeyDown={(e) => onKeyDown(e, i)}
            onClick={() => { if (!checked) onChange?.(o.id); }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
