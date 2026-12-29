import React from 'react';
import { Play, Star } from 'lucide-react';

// One take in the strip. take: { id, thumbUrl, videoUrl, label, kept, running, progress (0..100), partLabel }.
// A running take is a placeholder tile with its part and progress (not selectable). Without
// a thumbnail the card shows the take's own first frame (`videoUrl`, metadata only, muted).
// `inert` draws the tile without button semantics. `where` is 'local' or 'cloud'. A hover (or focus) shows a play mark over the thumbnail.
export default function TakeCard({ take, selected = false, inert = false, where = 'local', onSelect, t }) {
  const cls = ['sj-take', selected ? 'is-selected' : '', take.kept ? 'is-kept' : '', take.running ? 'is-running' : ''].filter(Boolean).join(' ');
  const whereLabel = where === 'cloud' ? t('take.cloud', 'Cloud') : t('take.local', 'This PC');
  const caption = (
    <>
      <span className="sj-take__label">{take.label}</span>
      <span className="sj-take__where">{whereLabel}</span>
    </>
  );

  const frame = take.thumbUrl ? <img className="sj-take__img" src={take.thumbUrl} alt="" /> : take.videoUrl ? (
    <video className="sj-take__img" src={take.videoUrl} preload="metadata" muted playsInline tabIndex={-1} aria-hidden="true" />
  ) : null;
  const star = take.kept ? (
    <span className="sj-take__badge">
      <Star size={12} fill="currentColor" role="img" aria-label={t('take.kept', 'Kept')} />
    </span>
  ) : null;

  if (take.running) {
    return (
      <div className={cls} role="status">
        <span className="sj-take__thumb">
          <span className="sj-take__running">
            <span className="sj-spinner sj-spinner--22" aria-hidden="true" />
            <span className="sj-take__part">{take.partLabel ?? t('take.running', 'Making')}</span>
            <span className="sj-take__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(take.progress || 0)}>
              <span style={{ width: `${Math.max(0, Math.min(100, Math.round(take.progress || 0)))}%` }} />
            </span>
          </span>
        </span>
        {caption}
      </div>
    );
  }

  // An inert tile is a plain box: no button, no pressed state, no hover play mark.
  if (inert) {
    return (
      <div className={`${cls} is-inert`}>
        <span className="sj-take__thumb">{frame}{star}</span>
        {caption}
      </div>
    );
  }

  return (
    <button type="button" className={cls} aria-pressed={selected} onClick={() => onSelect?.(take.id)}>
      <span className="sj-take__thumb">
        {frame}
        <span className="sj-take__play" aria-hidden="true"><Play size={14} fill="currentColor" /></span>
        {star}
      </span>
      {caption}
    </button>
  );
}
