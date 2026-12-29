import React from 'react';
import { formatMinutes } from '../model/clipMath.mjs';
import { segmentFills, overallPercent } from '../model/passSegments.mjs';
import Button from './Button.jsx';

// The card over the dimmed clip while a run works. `run` is a RunState from the host contract.
// One progress segment per part. Cancel (full width) shows only when run.cancellable; a
// cloud run says it keeps going instead. `leftMs` is optional: the page computes it from the
// estimate. Shown only when positive, so an unknown time is left out, never invented.
export default function PassProgress({ run, onCancel, leftMs = null, t }) {
  const { status, pass, passes, where, cancellable } = run;
  const joining = status === 'running' && passes > 1 && pass >= passes && (run.chunkProgress ?? 0) >= 100;
  let title;
  if (status === 'lost') title = t('progress.lost', 'SimpliJutsu lost track of this run');
  else if (status === 'queued') title = t('progress.queued', 'Waiting in the queue');
  else if (status === 'done') title = t('progress.done', 'Done');
  else if (joining) title = t('progress.joining', 'Joining the parts');
  else {
    title = passes > 1
      ? t('progress.part', 'Part {{part}} of {{parts}}', { part: pass, parts: passes })
      : t('progress.single', 'Making your video');
  }

  const lost = status === 'lost';
  let left = null;
  if (!lost && typeof leftMs === 'number' && leftMs > 0) {
    const f = formatMinutes(leftMs / 60000);
    left = f.key === 'time.aboutMinutes'
      ? t('progress.leftAbout', 'About {{min}} min left', f.params)
      : t('progress.leftAboutHours', 'About {{h}} h {{min}} min left', f.params);
  }
  const fills = segmentFills(run);
  const value = overallPercent(run);

  return (
    <div className="sj-progress" role="status" aria-label={title}>
      <div className="sj-progress__head">
        <span className="sj-progress__title">{title}</span>
        {left ? <span className="sj-progress__time">{left}</span> : null}
      </div>
      <div className="sj-progress__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label={title}>
        {fills.map((fill, i) => (
          <span key={i} className="sj-progress__seg">
            <span className={`sj-progress__fill${fill >= 100 ? ' is-done' : ''}`} style={{ width: `${fill}%` }} />
          </span>
        ))}
      </div>
      {run.phaseLabel && !lost ? <p className="sj-progress__phase">{run.phaseLabel}</p> : null}
      {lost ? null : (
        <p className="sj-progress__note">
          {where === 'cloud'
            ? t('progress.cloudKeeps', 'Runs on SimpliGen Cloud, you can leave the studio')
            : t('progress.keepsGoing', 'Running on this PC. You can leave the studio, it keeps going.')}
        </p>
      )}
      {lost ? null : cancellable ? (
        <Button kind="secondary" className="sj-progress__cancel" onClick={onCancel}>{t('progress.cancel', 'Cancel')}</Button>
      ) : null}
    </div>
  );
}
