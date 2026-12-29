import React from 'react';
import { ChevronDown, SlidersHorizontal } from 'lucide-react';
import Segmented from './Segmented.jsx';

// Collapsible settings: size and quality choices. Up to three choices are a Segmented radio
// group; more (a preset with a size ladder) are a dropdown, which a switch cannot fit. All state
// is props. `sizes` / `qualities` are [{ id, label }]. The head is a 34 high button: sliders
// icon, Settings, the summary (length, size, quality) on the right, a chevron. Locked
// (disabled) it dims to 45% with the rest of the inputs.
// More choices than this do not fit a switch in the panel.
const MAX_SEGMENTS = 3;

export default function SettingsFold({
  mode,
  length,
  size,
  quality,
  sizes = [],
  qualities = [],
  open = false,
  onToggle,
  onSizeChange,
  onQualityChange,
  disabled = false,
  t,
}) {
  const uid = React.useId();
  const bodyId = `${uid}-b`;
  const headId = `${uid}-h`;
  const sizeLabel = sizes.find((s) => s.id === size)?.label ?? '';
  const qualityLabel = qualities.find((q) => q.id === quality)?.label ?? '';
  const summary = [length, sizeLabel, qualityLabel].filter(Boolean).join(', ');

  const choices = (title, list, current, onPick) => (
    <div className="sj-fold__row">
      <span className="sj-fold__title">{title}</span>
      {list.length > MAX_SEGMENTS ? (
        <span className="sj-select">
          <select
            className="sj-select__input"
            aria-label={title}
            value={String(current)}
            disabled={disabled}
            onChange={(e) => {
              const picked = list.find((o) => String(o.id) === e.target.value);
              if (picked) onPick?.(picked.id);
            }}
          >
            {list.map((o) => <option key={String(o.id)} value={String(o.id)}>{o.label}</option>)}
          </select>
          <ChevronDown className="sj-select__chev" size={14} aria-hidden="true" />
        </span>
      ) : (
        <Segmented options={list} value={current} onChange={onPick} ariaLabel={title} size={26} disabled={disabled} />
      )}
    </div>
  );

  return (
    <div className={`sj-fold${open ? ' is-open' : ''}${disabled ? ' is-locked' : ''}`} data-mode={mode?.id}>
      <button type="button" id={headId} className="sj-fold__head" aria-expanded={open} aria-controls={bodyId} disabled={disabled} onClick={onToggle}>
        <SlidersHorizontal className="sj-fold__icon" size={14} aria-hidden="true" />
        <span className="sj-fold__label">{t('settings.title', 'Settings')}</span>
        <span className="sj-fold__summary">{summary}</span>
        <ChevronDown className="sj-fold__chev" size={14} aria-hidden="true" />
      </button>
      <div className="sj-fold__body" id={bodyId} role="region" aria-labelledby={headId}>
        <div className="sj-fold__inner">
          {sizes.length ? choices(t('settings.size', 'Size'), sizes, size, onSizeChange) : null}
          {qualities.length > 1 ? choices(t('settings.quality', 'Quality'), qualities, quality, onQualityChange) : null}
        </div>
      </div>
    </div>
  );
}
