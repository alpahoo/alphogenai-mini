import React from 'react';
import { Film, ArrowLeftRight, AlertTriangle } from 'lucide-react';
import { formatClock } from '../model/clipMath.mjs';
import Button from './Button.jsx';

// The strip above the player (52 high, level with the panel header): the film icon, the
// clip's name (truncated by CSS at 240 px), its facts as one caption string joined with
// " · ", "1 hard cut" as amber text with an alert icon when the selection holds a cut
// (plain text, never a chip), and Replace clip as a quiet button at the end. On a
// narrow stage the facts truncate first.
// clip: { name, seconds, width, height, hasAudio }. recipe: { sound: 'kept'|'new' }.
// cutsInSelection: how many of the clip's cuts fall inside the trim selection.
export default function ClipBar({ clip, recipe, cutsInSelection = 0, onReplace, t }) {
  const orientation = clip.height > clip.width
    ? t('clipbar.portrait', 'Portrait')
    : t('clipbar.landscape', 'Landscape');

  let sound;
  if (recipe.sound === 'new') sound = t('clipbar.soundNew', 'New sound for the new scene');
  else if (clip.hasAudio) sound = t('clipbar.soundKept', 'Original sound kept');
  else sound = t('clipbar.soundNone', 'This clip has no sound');

  const facts = [formatClock(clip.seconds), `${clip.width} \u00d7 ${clip.height}`, orientation, sound].join(' \u00b7 ');
  const cuts = cutsInSelection > 0
    ? (cutsInSelection === 1
      ? t('clipbar.cutsOne', '1 hard cut')
      : t('clipbar.cutsMany', '{{count}} hard cuts', { count: cutsInSelection }))
    : null;

  return (
    <div className="sj-clipbar">
      <Film size={16} className="sj-clipbar__icon" aria-hidden="true" />
      <span className="sj-clipbar__name" title={clip.name}>{clip.name}</span>
      <span className="sj-clipbar__facts" title={facts}>{facts}</span>
      {cuts ? (
        <span className="sj-clipbar__cuts">
          <AlertTriangle size={13} aria-hidden="true" />
          {cuts}
        </span>
      ) : null}
      <span className="sj-clipbar__spacer" />
      <Button kind="quiet" icon={<ArrowLeftRight size={14} aria-hidden="true" />} onClick={onReplace}>
        {t('clipbar.replace', 'Replace clip')}
      </Button>
    </div>
  );
}
