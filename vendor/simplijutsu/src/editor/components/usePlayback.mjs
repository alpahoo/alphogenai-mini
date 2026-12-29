import React from 'react';

/**
 * Play state, time and sound of a video element, for the player's own controls bar.
 * `videoRef` is the video the user hears and sees; `key` changes when the element is
 * replaced (another clip), so the listeners follow it. Sound is applied to the element
 * as `muted` (a video starts with its sound on).
 */
export function usePlayback(videoRef, key) {
  const [playing, setPlaying] = React.useState(false);
  const [time, setTime] = React.useState(0);
  const [duration, setDuration] = React.useState(0);
  const [soundOn, setSoundOn] = React.useState(true);

  React.useEffect(() => {
    const v = videoRef.current;
    if (!v) return undefined;
    const read = () => { setTime(v.currentTime || 0); setDuration(v.duration || 0); };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const events = ['timeupdate', 'loadedmetadata', 'durationchange', 'seeked'];
    events.forEach((e) => v.addEventListener(e, read));
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    setPlaying(!v.paused);
    read();
    return () => {
      events.forEach((e) => v.removeEventListener(e, read));
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
    };
  }, [videoRef, key]);

  React.useEffect(() => {
    if (videoRef.current) videoRef.current.muted = !soundOn;
  }, [videoRef, key, soundOn]);

  const toggle = React.useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) v.play?.().catch(() => {});
    else v.pause?.();
  }, [videoRef]);
  const toggleSound = React.useCallback(() => setSoundOn((on) => !on), []);

  return { playing, time, duration, soundOn, toggle, toggleSound };
}
