import React from 'react';
import { Plus, Upload, X } from 'lucide-react';
import { middleTruncate } from '../model/clipMath.mjs';

// One picture tile. `picture` is { name, previewUrl } or null. A click on the empty tile
// is `onChoose` (the host's picture chooser); a dropped file is `onFile`. An empty
// required slot says "Add a picture / or drop it here"; an empty optional slot is named
// by its `label` with "Optional" under it (the only place that tag appears). States are
// props: isNext (the step is next), isDragOver, isAttention, isChecking, disabled.
export default function PictureSlot({
  label,
  required = false,
  picture = null,
  onChoose,
  onFile,
  onRemove,
  onDragOverChange,
  isNext = false,
  isDragOver = false,
  isAttention = false,
  isChecking = false,
  disabled = false,
  t,
}) {
  const cls = [
    'sj-slot',
    picture ? 'is-filled' : '',
    !picture && required && isNext && !isAttention ? 'is-next' : '',
    isDragOver ? 'is-drag-over' : '',
    isAttention ? 'is-attention' : '',
    isChecking ? 'is-loading' : '',
    disabled ? 'is-disabled' : '',
  ].filter(Boolean).join(' ');

  const dragOver = (e) => {
    if (disabled || picture) return;
    e.preventDefault();
    onDragOverChange?.(true);
  };
  const dragLeave = (e) => {
    if (disabled || picture) return;
    // Moving onto a child of the tile is not leaving it.
    if (e.currentTarget.contains(e.relatedTarget)) return;
    onDragOverChange?.(false);
  };
  const drop = (e) => {
    if (disabled || picture) return;
    e.preventDefault();
    onDragOverChange?.(false);
    const file = e.dataTransfer?.files?.[0];
    if (file) onFile?.(file);
  };

  return (
    <div className={cls}>
      <div className="sj-slot__tile" onDragOver={dragOver} onDragLeave={dragLeave} onDrop={drop}>
        {picture ? (
          <>
            {picture.previewUrl ? <img className="sj-slot__img" src={picture.previewUrl} alt={picture.name ?? label} /> : null}
            <span className="sj-slot__name">{middleTruncate(picture.name ?? '', 22)}</span>
            <button
              type="button"
              className="sj-slot__remove"
              aria-label={t('slot.remove', 'Remove picture')}
              disabled={disabled}
              onClick={onRemove}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </>
        ) : isChecking ? (
          <div className="sj-slot__state" role="status">
            <span className="sj-spinner sj-spinner--22" aria-hidden="true" />
            <span>{t('slot.adding', 'Adding')}</span>
            <span className="sj-slot__bar" aria-hidden="true" />
          </div>
        ) : (
          <button type="button" className="sj-slot__empty" aria-label={t('slot.addNamed', 'Add a picture: {{label}}', { label })} disabled={disabled} onClick={onChoose}>
            {isDragOver ? <Upload size={20} aria-hidden="true" /> : required ? <Plus size={20} aria-hidden="true" /> : null}
            {isDragOver ? (
              <span className="sj-slot__title">{t('slot.dropToAdd', 'Drop to add')}</span>
            ) : required ? (
              <>
                <span className="sj-slot__title">{t('slot.add', 'Add a picture')}</span>
                <span className="sj-slot__sub">{t('slot.dropHere', 'or drop it here')}</span>
              </>
            ) : (
              <>
                <span className="sj-slot__title">{label}</span>
                <span className="sj-slot__sub">{t('slot.optional', 'Optional')}</span>
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}
