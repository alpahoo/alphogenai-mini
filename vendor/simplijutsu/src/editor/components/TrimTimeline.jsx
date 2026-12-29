import React from 'react';
import { Lock, Magnet, Minus, Pause, Play, Plus } from 'lucide-react';
import { formatClock } from '../model/clipMath.mjs';
import { passTicks, nudge, snapDrag } from '../model/timeline.mjs';
import {
  initialView, zoomView, panView, revealTrim, toX, toTime, rulerFive, partTags, frameSlots, slideTrim, setLength,
} from '../model/timelineView.mjs';

// How close (px) a dragged edge must come to a clip end or a cut to land on it.
const SNAP_REACH_PX = 8;
// The track's height: the frame pictures are drawn this high.
const TRACK_HEIGHT = 52;
// A part tag ("Part 2") is drawn only when its part is this wide.
const PART_TAG_MIN_PX = 56;
// A press that moves less than this is a click, not a drag.
const CLICK_PX = 3;

/** The width of an element, kept current. */
function useWidth(ref) {
  const [width, setWidth] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** The player's current time and whether it plays, read every frame while it plays. */
function usePlayhead(videoRef, mediaKey) {
  const [time, setTime] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);
  React.useEffect(() => {
    const v = videoRef?.current;
    if (!v) return undefined;
    let raf = 0;
    const read = () => setTime(v.currentTime || 0);
    const loop = () => { read(); raf = requestAnimationFrame(loop); };
    const onPlay = () => { setPlaying(true); cancelAnimationFrame(raf); raf = requestAnimationFrame(loop); };
    const onPause = () => { setPlaying(false); cancelAnimationFrame(raf); read(); };
    v.addEventListener('play', onPlay);
    v.addEventListener('pause', onPause);
    v.addEventListener('ended', onPause);
    v.addEventListener('seeked', read);
    v.addEventListener('timeupdate', read);
    v.addEventListener('loadedmetadata', read);
    read();
    if (!v.paused) onPlay();
    return () => {
      cancelAnimationFrame(raf);
      v.removeEventListener('play', onPlay);
      v.removeEventListener('pause', onPause);
      v.removeEventListener('ended', onPause);
      v.removeEventListener('seeked', read);
      v.removeEventListener('timeupdate', read);
      v.removeEventListener('loadedmetadata', read);
    };
  }, [videoRef, mediaKey]);
  return { time, playing };
}

/**
 * The trim panel: a top row (play the selection, its range and length, the one
 * second buttons, and the lock note while a run goes), the clip's frames with the
 * selection (drag its edges, or the whole of it to move it along), the player's
 * playhead, part lines with "Part N" tags, amber cut lines, and a ruler of five times.
 *
 * length: clip seconds. trim: { start, end }. limits: { min, max }. passes: parts.
 * cuts: seconds. fills: number[] 0..1 from fillFor(run), or null when idle.
 * locked: the selection cannot change. running: a run goes (the panel says so).
 * snap: a dragged edge lands on whole seconds of run, a clip end or a cut (Alt drags
 * freely). onSnapToggle: the magnet switch in the top row turns it off and on.
 * videoRef: the player, which the timeline seeks and plays.
 * strip: { url, count, tileWidth, tileHeight } frame pictures, or null.
 */
export default function TrimTimeline({
  length, trim, limits, passes, cuts = [], fills = null, locked = false, running = false,
  snap = true, onSnapToggle, onTrimChange, videoRef = null, mediaKey = null, strip = null, t,
}) {
  const trackRef = React.useRef(null);
  const rootRef = React.useRef(null);
  const width = useWidth(trackRef);
  const [view, setView] = React.useState(() => initialView(length, trim));
  const [drag, setDrag] = React.useState(null); // { kind, x0, trim0, moved }
  const [hoverX, setHoverX] = React.useState(null);
  const [looping, setLooping] = React.useState(false);
  const { time, playing } = usePlayhead(videoRef, mediaKey);

  // A new clip opens on its own view; a selection moved elsewhere (a banner's fix)
  // brings the view to it, though never in the middle of a drag.
  React.useEffect(() => { setView(initialView(length, trim)); }, [length, mediaKey]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    if (!drag) setView((v) => revealTrim(v, trim, length));
  }, [trim.start, trim.end, length, drag]); // eslint-disable-line react-hooks/exhaustive-deps

  // Play the selection: from its start, back to its start at its end, until paused.
  React.useEffect(() => { if (!playing) setLooping(false); }, [playing]);
  React.useEffect(() => {
    const v = videoRef?.current;
    if (!looping || !v) return;
    if (time >= trim.end - 0.04 || time < trim.start - 0.25) v.currentTime = trim.start;
  }, [looping, time, trim.start, trim.end, videoRef]);

  // Ctrl (or Cmd) and the wheel zoom around the pointer; Shift and the wheel, or a
  // sideways wheel, move along the clip. A plain wheel is left to the page.
  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      const rect = trackRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const anchor = toTime(e.clientX - rect.left, view, rect.width);
        setView((v) => zoomView(v, e.deltaY > 0 ? 1.25 : 0.8, anchor, length));
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        const delta = (e.shiftKey ? e.deltaY : e.deltaX) || e.deltaY;
        setView((v) => panView(v, (delta / rect.width) * (v.to - v.from), length));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [view, length]);

  const span = view.to - view.from;
  const x = (s) => toX(s, view, width);
  const reach = width > 0 ? (SNAP_REACH_PX / width) * span : 0;
  const zoomed = span < length - 1e-6;

  const seek = (seconds) => {
    const v = videoRef?.current;
    if (!v) return;
    if (!v.paused) v.pause();
    v.currentTime = Math.max(0, Math.min(length, seconds));
  };
  const timeAt = (clientX) => {
    const rect = trackRef.current.getBoundingClientRect();
    return toTime(clientX - rect.left, view, rect.width);
  };

  const begin = (kind) => (e) => {
    if (locked || e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ kind, x0: e.clientX, trim0: trim, moved: false });
    if (kind === 'scrub') seek(timeAt(e.clientX));
  };
  const onDragMove = (e) => {
    if (!drag) return;
    const moved = drag.moved || Math.abs(e.clientX - drag.x0) >= CLICK_PX;
    if (moved !== drag.moved) setDrag({ ...drag, moved });
    if (drag.kind === 'scrub') { seek(timeAt(e.clientX)); return; }
    if (!moved) return;
    const snapping = snap && !e.altKey;
    if (drag.kind === 'range') {
      const delta = ((e.clientX - drag.x0) / (width || 1)) * span;
      const next = slideTrim(drag.trim0, delta, length, { snap: snapping, cuts, reach });
      onTrimChange(next);
      seek(next.start);
      return;
    }
    const secs = timeAt(e.clientX);
    const current = drag.kind === 'start' ? trim.start : trim.end;
    const next = snapping
      ? snapDrag(trim, drag.kind, secs, length, limits, { cuts, reach })
      : nudge(trim, drag.kind, secs - current, length, limits);
    onTrimChange(next);
    seek(drag.kind === 'start' ? next.start : next.end);
  };
  const onDragEnd = (e) => {
    // A click on the selection shows that moment rather than moving anything.
    if (drag?.kind === 'range' && !drag.moved) seek(timeAt(e.clientX));
    setDrag(null);
  };

  const onHandleKey = (handle) => (e) => {
    if (locked) return;
    const step = e.shiftKey ? 1 : 0.1;
    let delta = 0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = step;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -step;
    else return;
    e.preventDefault();
    const next = nudge(trim, handle, delta, length, limits);
    onTrimChange(next);
    seek(handle === 'start' ? next.start : next.end);
  };
  const onRangeKey = (e) => {
    if (locked) return;
    const step = e.shiftKey ? 1 : 0.1;
    let delta = 0;
    if (e.key === 'ArrowRight') delta = step;
    else if (e.key === 'ArrowLeft') delta = -step;
    else return;
    e.preventDefault();
    const next = slideTrim(trim, delta, length);
    onTrimChange(next);
    seek(next.start);
  };

  const playSelection = () => {
    const v = videoRef?.current;
    if (!v) return;
    if (playing && looping) { v.pause(); return; }
    if (v.currentTime < trim.start || v.currentTime >= trim.end - 0.05) v.currentTime = trim.start;
    setLooping(true);
    v.play?.()?.catch?.(() => setLooping(false));
  };

  const len = Math.round((trim.end - trim.start) * 10) / 10;
  const lengthTo = (seconds) => {
    const next = setLength(trim, seconds, length, limits);
    onTrimChange(next);
  };
  const atMin = len <= Math.min(limits.min, length) + 1e-6;
  const atMax = len >= Math.min(limits.max, length) - 1e-6;

  const ticks = passTicks(trim, passes);
  const five = rulerFive(view);
  const slots = frameSlots(view, width, strip, length, TRACK_HEIGHT);
  const slotWidth = strip ? strip.tileWidth * (TRACK_HEIGHT / strip.tileHeight) : 0;
  const startX = x(trim.start);
  const endX = x(trim.end);
  const rangeW = Math.max(0, endX - startX);
  const partBounds = [trim.start, ...ticks, trim.end];
  const showPlayhead = time >= view.from && time <= view.to;
  const visible = (s) => s >= view.from - 1e-6 && s <= view.to + 1e-6;
  const handleLabel = { start: t('trim.start', 'Trim start'), end: t('trim.end', 'Trim end') };
  const playLabel = playing && looping ? t('trim.stopSelection', 'Stop') : t('trim.playSelection', 'Play selection');

  const renderHandle = (name, value) => (
    <button
      type="button"
      role="slider"
      className={`sj-trim__handle sj-trim__handle--${name}${drag?.kind === name ? ' is-dragging' : ''}`}
      style={{ left: `${x(value)}px` }}
      aria-label={handleLabel[name]}
      title={snap ? t('trim.altHint', 'Hold Alt to drag freely') : undefined}
      aria-valuemin={0}
      aria-valuemax={length}
      aria-valuenow={value}
      aria-valuetext={formatClock(value)}
      aria-orientation="horizontal"
      disabled={locked}
      onPointerDown={begin(name)}
      onKeyDown={onHandleKey(name)}
    >
      {drag?.kind === name || (drag?.kind === 'range' && drag.moved) ? (
        <span className="sj-trim__bubble" aria-hidden="true">{formatClock(value)}</span>
      ) : null}
    </button>
  );

  return (
    <div
      ref={rootRef}
      className={`sj-trim${locked ? ' is-locked' : ''}${running ? ' is-running' : ''}${drag ? ' is-dragging' : ''}`}
      onPointerMove={onDragMove}
      onPointerUp={onDragEnd}
      onPointerCancel={() => setDrag(null)}
    >
      <div className="sj-trim__top">
        <button
          type="button"
          className="sj-trim__play"
          aria-label={playLabel}
          disabled={locked || !videoRef}
          onClick={playSelection}
        >
          {playing && looping ? <Pause size={13} aria-hidden="true" /> : <Play size={13} aria-hidden="true" />}
          <span>{playLabel}</span>
        </button>
        <span className="sj-trim__range-text">
          {t('trim.rangeText', '{{start}} to {{end}}', { start: formatClock(trim.start), end: formatClock(trim.end) })}
        </span>
        <span className="sj-trim__selected">{t('trim.selected', '{{seconds}} s selected', { seconds: len })}</span>
        <span className="sj-trim__spacer" />
        {running ? (
          <span className="sj-trim__locknote">
            <Lock size={12} aria-hidden="true" />
            <span>{t('trim.lockedNote', 'Locked while it runs')}</span>
          </span>
        ) : null}
        {onSnapToggle ? (
          <button
            type="button"
            className={`sj-trim__step sj-trim__snap${snap ? ' is-on' : ''}`}
            aria-pressed={snap}
            aria-label={t('trim.snap', "Snap to whole seconds, the clip's ends and cuts")}
            title={snap
              ? t('trim.snapOn', "Snapping to whole seconds, the clip's ends and cuts. Hold Alt to drag freely.")
              : t('trim.snapOff', "Snapping is off. Click to snap to whole seconds, the clip's ends and cuts.")}
            disabled={locked}
            onClick={onSnapToggle}
          >
            <Magnet size={13} aria-hidden="true" />
            <span>{t('trim.snapLabel', 'Snap')}</span>
          </button>
        ) : null}
        {zoomed ? (
          <button type="button" className="sj-trim__step" onClick={() => setView({ from: 0, to: length })}>
            {t('trim.wholeClip', 'Whole clip')}
          </button>
        ) : null}
        <button
          type="button"
          className="sj-trim__step"
          aria-label={t('trim.shorter', 'One second shorter')}
          title={t('trim.shorter', 'One second shorter')}
          disabled={locked || atMin}
          onClick={() => lengthTo(Math.ceil(len - 1e-6) - 1)}
        >
          <Minus size={12} aria-hidden="true" />
          <span>{t('trim.oneSecond', '1 s')}</span>
        </button>
        <button
          type="button"
          className="sj-trim__step"
          aria-label={t('trim.longer', 'One second longer')}
          title={t('trim.longer', 'One second longer')}
          disabled={locked || atMax}
          onClick={() => lengthTo(Math.floor(len + 1e-6) + 1)}
        >
          <Plus size={12} aria-hidden="true" />
          <span>{t('trim.oneSecond', '1 s')}</span>
        </button>
      </div>

      <div
        ref={trackRef}
        className="sj-trim__track"
        style={{ height: `${TRACK_HEIGHT}px` }}
        title={t('trim.trackHint', 'Click or drag to see a moment. Ctrl and scroll to zoom, Shift and scroll to move along the clip.')}
        onPointerDown={begin('scrub')}
        onPointerMove={(e) => { if (!drag) setHoverX(e.clientX - trackRef.current.getBoundingClientRect().left); }}
        onPointerLeave={() => setHoverX(null)}
      >
        <div className="sj-trim__frames" aria-hidden="true">
          {slots.map((slot) => (
            <span
              key={slot.x}
              className="sj-trim__frame"
              style={{
                left: `${slot.x}px`,
                width: `${slotWidth}px`,
                backgroundImage: `url("${strip.url}")`,
                backgroundSize: `${strip.count * slotWidth}px ${TRACK_HEIGHT}px`,
                backgroundPosition: `${-slot.index * slotWidth}px 0`,
              }}
            />
          ))}
        </div>
        <span className="sj-trim__shade" aria-hidden="true" style={{ left: 0, width: `${Math.max(0, Math.min(width, startX))}px` }} />
        <span className="sj-trim__shade" aria-hidden="true" style={{ left: `${Math.max(0, endX)}px`, right: 0 }} />
        {cuts.filter(visible).map((s) => (
          <span key={s} className="sj-trim__cut" style={{ left: `${x(s)}px` }} title={formatClock(s)} aria-hidden="true" />
        ))}

        <div
          className="sj-trim__range"
          role="slider"
          tabIndex={locked ? -1 : 0}
          aria-label={t('trim.selection', 'Selection: drag to move it along the clip, or use the arrow keys')}
          aria-valuemin={0}
          aria-valuemax={length}
          aria-valuenow={trim.start}
          aria-valuetext={t('trim.rangeText', '{{start}} to {{end}}', { start: formatClock(trim.start), end: formatClock(trim.end) })}
          style={{ left: `${startX}px`, width: `${rangeW}px` }}
          onPointerDown={begin('range')}
          onKeyDown={onRangeKey}
        >
          {fills ? fills.map((f, i) => (
            <span
              key={i}
              className="sj-trim__fill"
              style={{ left: `${(i / fills.length) * 100}%`, width: `${(f / fills.length) * 100}%` }}
            />
          )) : null}
          {ticks.map((s) => <span key={s} className="sj-trim__tick" style={{ left: `${x(s) - startX}px` }} aria-hidden="true" />)}
          {passes > 1 ? partTags(partBounds, view, width, PART_TAG_MIN_PX).map((tag) => (
            <span key={`p${tag.part}`} className="sj-trim__part" style={{ left: `${tag.left + 6}px` }} aria-hidden="true">
              {t('trim.partTag', 'Part {{part}}', { part: tag.part })}
            </span>
          )) : null}
        </div>

        {renderHandle('start', trim.start)}
        {renderHandle('end', trim.end)}

        {showPlayhead ? <span className="sj-trim__playhead" style={{ left: `${x(time)}px` }} aria-hidden="true" /> : null}
        {hoverX !== null && !drag ? (
          <span className="sj-trim__hover" style={{ left: `${hoverX}px` }} aria-hidden="true">
            <span className="sj-trim__hovertime">{formatClock(toTime(hoverX, view, width))}</span>
          </span>
        ) : null}
      </div>

      <div className="sj-trim__ruler" aria-hidden="true">
        {five.map((m, i) => (
          <span
            key={m.t}
            className={`sj-trim__time${i === 0 ? ' is-first' : ''}${i === five.length - 1 ? ' is-last' : ''}`}
            style={{ left: `${m.share * 100}%` }}
          >
            {m.label}
          </span>
        ))}
      </div>
    </div>
  );
}
