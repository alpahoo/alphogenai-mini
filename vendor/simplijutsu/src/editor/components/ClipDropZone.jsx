import React from 'react';
import { Film } from 'lucide-react';
import Button from './Button.jsx';
import ErrorDetails from './ErrorDetails.jsx';

// The empty-state drop target. "Choose a clip" is `onChoose` (the host's picker, asked
// inside the click); a dropped File is `onFile` (the host decides what to do with it,
// and may refuse it). States: default, drag over, reading (spinner), rejected (`error` text, with `details` when SimpliGen sent a code).
export default function ClipDropZone({ onFile, onChoose, isReading = false, error = null, details = null, onCopy = null, t }) {
  const [over, setOver] = React.useState(false);
  const cls = ['sj-dropzone', over ? 'is-drag-over' : '', isReading ? 'is-reading' : '', error ? 'is-rejected' : ''].filter(Boolean).join(' ');

  const onDrop = (e) => {
    e.preventDefault();
    setOver(false);
    if (isReading) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) onFile?.(file);
  };

  return (
    <div
      className={cls}
      onDragOver={(e) => { e.preventDefault(); if (!isReading) setOver(true); }}
      onDragLeave={(e) => { if (e.currentTarget.contains(e.relatedTarget)) return; setOver(false); }}
      onDrop={onDrop}
    >
      {isReading ? (
        <div className="sj-dropzone__body" role="status">
          <span className="sj-spinner sj-spinner--22" aria-hidden="true" />
          <span className="sj-dropzone__title">{t('dropzone.reading', 'Reading your clip')}</span>
        </div>
      ) : (
        <div className="sj-dropzone__body">
          <Film size={28} aria-hidden="true" />
          <span className="sj-dropzone__title">{t('dropzone.title', 'Drop a clip here')}</span>
          <span className="sj-dropzone__hint">{t('dropzone.hint', 'MP4 or MOV. You choose the part to change after it loads.')}</span>
          <Button kind="secondary" onClick={onChoose}>
            {t('dropzone.browse', 'Choose a clip')}
          </Button>
          {error ? <span className="sj-dropzone__error" role="alert">{error}</span> : null}
          {error && details ? <ErrorDetails details={details} onCopy={onCopy} t={t} /> : null}
        </div>
      )}
    </div>
  );
}
