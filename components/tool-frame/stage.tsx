"use client";

import { useEffect, useState, type RefObject } from "react";
import { usePlayback } from "@/vendor/simplijutsu/src/editor/components/usePlayback.mjs";
import PlayerControls from "@/vendor/simplijutsu/src/editor/components/PlayerControls.jsx";
import { createTexts } from "@/components/simplijutsu/texts";

const t = createTexts(false);

/** The result, with the same player as Studio Remplacer, at the video's own shape. `onTime` feeds the timeline's cursor. */
export function Player({ src, videoRef, onTime, onError }: { src: string; videoRef: RefObject<HTMLVideoElement | null>; onTime?: (seconds: number) => void; onError?: () => void }) {
  const playback = usePlayback(videoRef, src);
  const [ratio, setRatio] = useState(16 / 9);
  useEffect(() => { onTime?.(playback.time); }, [onTime, playback.time]);
  return (
    <div className="sj-player-fit">
      <div className="sj-player" style={{ "--sj-ratio": ratio } as React.CSSProperties}>
        <video key={src} ref={videoRef} className="sj-player__video" src={src} playsInline preload="metadata" aria-label="Résultat" onClick={playback.toggle} onError={onError}
          onLoadedMetadata={(e) => { const { videoWidth: w, videoHeight: h } = e.currentTarget; if (w && h) setRatio(w / h); }} />
        <PlayerControls playback={playback} t={t} />
      </div>
    </div>
  );
}

/**
 * A render at work. `estimated`: nobody tells us the real progress, so the bar follows the usual duration
 * of such renders. It says so, and never reaches the end by itself.
 */
export function ProgressCard({ title, percent, estimated, note }: { title: string; percent: number; estimated: boolean; note: string }) {
  const value = Math.round(Math.max(0, Math.min(100, percent)));
  return (
    <div className="tf-center">
      <div className="sj-progress" role="status" aria-label={title}>
        <div className="sj-progress__head"><span className="sj-progress__title">{title}</span><span className="sj-progress__time">{estimated ? `environ ${value} %` : `${value} %`}</span></div>
        <div className="sj-progress__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-label={title}>
          <span className="sj-progress__seg"><span className="sj-progress__fill" style={{ width: `${value}%` }} /></span>
        </div>
        {estimated ? <p className="sj-progress__phase">Avancement estimé d&apos;après la durée habituelle : le fournisseur ne donne pas le vrai.</p> : null}
        <p className="sj-progress__note">{note}</p>
      </div>
    </div>
  );
}

/** The current time, refreshed while something is running. */
export function useNow(active: boolean, everyMs = 5_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [active, everyMs]);
  return now;
}
