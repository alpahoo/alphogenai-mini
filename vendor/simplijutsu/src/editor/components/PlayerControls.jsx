import React from 'react';
import { Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { formatPlayerTime } from '../model/clipMath.mjs';

// The controls bar at the bottom of the player: play, sound, then either the time
// ("0:00.0 / 0:24.0", before any take) or the `toolbar` (the Compare / Take only switch),
// placed at the right. `playback` is usePlayback's result for the video it drives.
export default function PlayerControls({ playback, toolbar = null, t }) {
  const { playing, soundOn, time, duration, toggle, toggleSound } = playback;
  return (
    <div className="sj-pcontrols">
      <button
        type="button"
        className="sj-pcontrols__btn"
        aria-label={playing ? t('compare.pause', 'Pause') : t('compare.play', 'Play')}
        onClick={toggle}
      >
        {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
      </button>
      <button
        type="button"
        className="sj-pcontrols__btn"
        aria-label={soundOn ? t('compare.soundOff', 'Turn the sound off') : t('compare.soundOn', 'Turn the sound on')}
        onClick={toggleSound}
      >
        {soundOn ? <Volume2 size={14} aria-hidden="true" /> : <VolumeX size={14} aria-hidden="true" />}
      </button>
      {toolbar ? null : <span className="sj-pcontrols__time">{formatPlayerTime(time, duration)}</span>}
      {toolbar ? <span className="sj-pcontrols__end">{toolbar}</span> : null}
    </div>
  );
}
