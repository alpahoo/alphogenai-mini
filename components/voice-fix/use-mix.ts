"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

export type Voice = { buffer: AudioBuffer; /** Where the take starts in the video, in seconds. */ at: number; from: number; to: number; gain_db: number };
const FADE = 0.015;

/** Downloads a sound once and decodes it. Null while it comes; `failed` when it cannot be read. */
export function useSound(url: string | null): { buffer: AudioBuffer | null; failed: boolean } {
  const [got, setGot] = useState<{ url: string; buffer: AudioBuffer | null } | null>(null);
  useEffect(() => {
    if (!url) return;
    const stop = new AbortController();
    void (async () => {
      const res = await fetch(url, { signal: stop.signal });
      if (!res.ok) throw new Error(`sound ${res.status}`);
      const buffer = await new OfflineAudioContext(2, 1, 48_000).decodeAudioData(await res.arrayBuffer());
      if (!stop.signal.aborted) setGot({ url, buffer });
    })().catch(() => { if (!stop.signal.aborted) setGot({ url, buffer: null }); });
    return () => stop.abort();
  }, [url]);
  const mine = got?.url === url ? got : null;
  return { buffer: mine?.buffer ?? null, failed: !!mine && !mine.buffer };
}

/**
 * Plays the picture with the sound as it will be: the original goes quiet where the new voice is laid.
 * The computer mixes the kept version the same way (melanger, in tools/voice-studio/moteur.py).
 */
export function useMix(video: RefObject<HTMLVideoElement | null>) {
  const ctx = useRef<AudioContext | null>(null);
  const nodes = useRef<AudioBufferSourceNode[]>([]);
  const clock = useRef<{ from: number; to: number; started: number; /** Passages still to play after this one. */ next: { from: number; to: number }[]; base: AudioBuffer } | null>(null);
  const turn = useRef(0);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);

  const stop = useCallback(() => {
    turn.current++;
    for (const n of nodes.current) { try { n.stop(); } catch { /* not started */ } }
    nodes.current = [];
    clock.current = null;
    video.current?.pause();
    setPlaying(false);
  }, [video]);

  const seek = useCallback((seconds: number) => { stop(); if (video.current) video.current.currentTime = seconds; setAt(seconds); }, [stop, video]);

  const play = useCallback(async (base: AudioBuffer, voice: Voice | null, from: number, to: number, parts?: { from: number; to: number }[]) => {
    stop();
    const [first, ...next] = parts ?? [{ from, to }];
    ({ from, to } = first);
    const mine = ++turn.current;
    const c = (ctx.current ??= new AudioContext());
    await c.resume();
    const v = video.current;
    from = Math.max(0, from); to = Math.min(base.duration, to);
    if (v) {
      v.currentTime = from;
      await new Promise<void>((ok) => { if (!v.seeking) return ok(); v.addEventListener("seeked", () => ok(), { once: true }); setTimeout(ok, 800); });
      await v.play().catch(() => undefined);
    }
    if (mine !== turn.current) return;
    const now = c.currentTime + 0.05;
    const when = (t: number) => now + Math.max(0, t - from);
    const original = c.createBufferSource(), quiet = c.createGain();
    original.buffer = base;
    original.connect(quiet).connect(c.destination);
    nodes.current.push(original);
    if (voice && voice.to > from && voice.from < to) {
      const inside = from > voice.from;
      quiet.gain.setValueAtTime(inside ? 0 : 1, now);
      if (!inside) { quiet.gain.setValueAtTime(1, when(voice.from)); quiet.gain.linearRampToValueAtTime(0, when(voice.from) + FADE); }
      quiet.gain.setValueAtTime(0, when(voice.to) + FADE); quiet.gain.linearRampToValueAtTime(1, when(voice.to) + 2 * FADE);
      const start = Math.max(voice.from, voice.at, from), end = Math.min(voice.to, voice.at + voice.buffer.duration);
      if (end - start > 2 * FADE) {
        const said = c.createBufferSource(), level = c.createGain(), gain = 10 ** (voice.gain_db / 20);
        said.buffer = voice.buffer;
        said.connect(level).connect(c.destination);
        level.gain.setValueAtTime(0, when(start)); level.gain.linearRampToValueAtTime(gain, when(start) + FADE);
        level.gain.setValueAtTime(gain, when(end) - FADE); level.gain.linearRampToValueAtTime(0, when(end));
        said.start(when(start), start - voice.at, end - start);
        nodes.current.push(said);
      }
    }
    original.start(now, from, to - from);
    clock.current = { from, to, started: now, next, base };
    setPlaying(true);
  }, [stop, video]);

  const again = useRef(play);
  useEffect(() => { again.current = play; }, [play]);
  // The sound leads; the picture follows it.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const k = clock.current, c = ctx.current, v = video.current;
      if (!k || !c) return;
      const t = k.from + Math.max(0, c.currentTime - k.started);
      if (t >= k.to) { setAt(k.to); stop(); if (k.next.length > 0) void again.current(k.base, null, 0, 0, k.next); return; }
      if (v && !v.seeking && Math.abs(v.currentTime - t) > 0.12) v.currentTime = t;
      setAt(t);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, stop, video]);
  useEffect(() => () => { stop(); void ctx.current?.close(); ctx.current = null; }, [stop]);

  return { playing, at, play, stop, seek };
}
