import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import PlayerControls from './PlayerControls.jsx';
import { usePlayback } from './usePlayback.mjs';
import { beforeTarget } from '../model/compareSync.mjs';

const DRIFT = 0.08;
const GRIP_STEP = 5;

// Before and after from one clock. The after video is the master; the before follows its
// currentTime on timeupdate and seeks only when they drift past 0.08 s. `position` is the
// handle in percent (0..100). mode: 'slider' | 'take' (take only, no before).
// `beforeStart` is where the take starts in the before clip (seconds): the before side
// plays at the take's time plus that, so both show the same moment.
// The take plays with its sound (the before stays muted). Neither view has native controls:
// the controls bar (play, sound, and the `toolbar` node at the right, the Compare / Take
// only switch) drives the after video, and the before follows it. The grip is a slider
// the arrow keys move by 5%, Home and End go to 0% and 100%. It stays a span with role=slider because the knob rides a pointer-captured frame and a native range input cannot be styled to that knob. Take only shows `takeName` as the top left tag.
export default function CompareView({ before, after, position, onPositionChange, mode = 'slider', aspect = '16 / 9', beforeStart = 0, takeName = null, toolbar = null, t }) {
  const beforeRef = React.useRef(null);
  const afterRef = React.useRef(null);
  const frameRef = React.useRef(null);
  const dragging = React.useRef(false);
  const showBefore = mode === 'slider' && !!before;
  const playback = usePlayback(afterRef, after);

  const offset = Number.isFinite(beforeStart) && beforeStart > 0 ? beforeStart : 0;
  // The before side has no loop of its own: each time the after loops (a seek) it is
  // put back at the same moment, and started again if it had reached its end.
  // Near the source's end the target is held just before it (beforeTarget), and an
  // ended before side is not restarted: play() on an ended video starts again from 0.
  const align = () => {
    const a = afterRef.current;
    const b = beforeRef.current;
    if (!a || !b) return;
    const { time, atEnd } = beforeTarget(a.currentTime, offset, b.duration);
    b.currentTime = time;
    if (!atEnd && !a.paused && b.paused) b.play?.().catch(() => {});
  };
  const sync = () => {
    const a = afterRef.current;
    const b = beforeRef.current;
    if (!a || !b) return;
    if (Math.abs(b.currentTime - beforeTarget(a.currentTime, offset, b.duration).time) > DRIFT) align();
  };
  const onPlay = () => { beforeRef.current?.play?.().catch(() => {}); };
  const onPause = () => { beforeRef.current?.pause?.(); };
  const onSeeked = () => align();

  const fromPointer = (e) => {
    const rect = frameRef.current.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const pct = ((e.clientX - rect.left) / rect.width) * 100;
    onPositionChange(Math.min(100, Math.max(0, Math.round(pct * 10) / 10)));
  };

  const onGripKey = (e) => {
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      onPositionChange(e.key === 'Home' ? 0 : 100);
      return;
    }
    const step = { ArrowLeft: -GRIP_STEP, ArrowDown: -GRIP_STEP, ArrowRight: GRIP_STEP, ArrowUp: GRIP_STEP }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    onPositionChange(Math.min(100, Math.max(0, Math.round(position) + step)));
  };

  return (
    <div className="sj-compare" style={{ aspectRatio: aspect }}>
      <div
        className="sj-compare__frame"
        ref={frameRef}
        onPointerDown={showBefore ? (e) => { dragging.current = true; e.currentTarget.setPointerCapture?.(e.pointerId); fromPointer(e); } : undefined}
        onPointerMove={showBefore ? (e) => { if (dragging.current) fromPointer(e); } : undefined}
        onPointerUp={() => { dragging.current = false; }}
      >
        <video
          ref={afterRef}
          className="sj-compare__video"
          src={after}
          loop
          playsInline
          autoPlay
          onTimeUpdate={showBefore ? sync : undefined}
          onPlay={showBefore ? onPlay : undefined}
          onPause={showBefore ? onPause : undefined}
          onSeeked={showBefore ? onSeeked : undefined}
        />
        {showBefore ? (
          <>
            <div className="sj-compare__before" style={{ clipPath: `inset(0 ${100 - position}% 0 0)` }}>
              <video ref={beforeRef} className="sj-compare__video" src={before} muted playsInline autoPlay onLoadedMetadata={align} />
            </div>
            <span className="sj-compare__tag sj-compare__tag--before">{t('compare.before', 'Before')}</span>
            <span className="sj-compare__tag sj-compare__tag--after">{t('compare.after', 'After')}</span>
            <span className="sj-compare__line" style={{ left: `${position}%` }}>
              <span
                className="sj-compare__knob"
                role="slider"
                tabIndex={0}
                aria-orientation="horizontal"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(position)}
                aria-valuetext={`${Math.round(position)}%`}
                aria-label={t('compare.handle', 'Drag to compare before and after')}
                onKeyDown={onGripKey}
              >
                <ChevronLeft size={12} aria-hidden="true" />
                <ChevronRight size={12} aria-hidden="true" />
              </span>
            </span>
          </>
        ) : takeName ? (
          <span className="sj-compare__tag sj-compare__tag--before">{takeName}</span>
        ) : null}
      </div>
      <PlayerControls playback={playback} toolbar={toolbar} t={t} />
    </div>
  );
}
