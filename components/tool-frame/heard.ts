"use client";

import { useEffect, useState } from "react";
import { alignLines, voiceScore, type ExpectedLine, type HeardLine } from "@/lib/speech-align";
import type { Moment } from "./strip";

const RATE = 16_000;
const SAVED = "alphogen.heard.1.";

export type Spoken = ExpectedLine & { title: string; tone: Moment["tone"] };
export type Heard = { state: "none" | "listening" | "failed" } | { state: "ready"; lines: HeardLine[]; seconds: number };

type Saved = { lines: HeardLine[]; seconds: number };
function saved(key: string, count: number): Saved | null {
  try {
    const value = JSON.parse(localStorage.getItem(SAVED + key) ?? "null") as Saved | null;
    return value?.lines.length === count ? value : null;
  } catch { return null; }
}

/** Finds when the lines are really spoken, from the sound of the video. Done once per video, in the browser, for free. */
export function useHeard(videoUrl: string | null | undefined, soundUrl: string | null, lines: Spoken[]): Heard {
  const [result, setResult] = useState<{ key: string; heard: Heard } | null>(null);
  const script = JSON.stringify(lines.map(({ text, from, to }) => ({ text, from, to })));
  const key = videoUrl && soundUrl && lines.length > 0 ? videoUrl : null;
  useEffect(() => {
    if (!key || !soundUrl) return;
    const expected = JSON.parse(script) as ExpectedLine[];
    const known = saved(key, expected.length);
    if (known) { setResult({ key, heard: { state: "ready", ...known } }); return; }
    const stop = new AbortController();
    setResult({ key, heard: { state: "listening" } });
    void (async () => {
      const res = await fetch(soundUrl, { signal: stop.signal });
      if (!res.ok) throw new Error(`sound ${res.status}`);
      const audio = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await res.arrayBuffer());
      const heard = alignLines(voiceScore(audio.getChannelData(0), RATE), expected);
      if (!heard) throw new Error("no voice");
      if (stop.signal.aborted) return;
      const value = { lines: heard, seconds: audio.duration };
      try { localStorage.setItem(SAVED + key, JSON.stringify(value)); } catch { /* read again next time */ }
      setResult({ key, heard: { state: "ready", ...value } });
    })().catch(() => { if (!stop.signal.aborted) setResult({ key, heard: { state: "failed" } }); });
    return () => stop.abort();
  }, [key, soundUrl, script]);
  return key && result?.key === key ? result.heard : { state: "none" };
}

/** The timeline as it is heard: one block per line, and the silences between them. */
export function heardMoments(lines: Spoken[], heard: HeardLine[], seconds: number): Moment[] {
  const moments: Moment[] = [];
  let cursor = 0;
  const silence = (to: number) => { if (to - cursor >= 0.4) moments.push({ from: cursor, to, title: "Silence", text: "", tone: "silent" }); };
  lines.forEach((line, i) => {
    silence(heard[i].from);
    moments.push({ from: heard[i].from, to: heard[i].to, title: line.title, text: `« ${line.text} »`, tone: line.tone });
    cursor = heard[i].to;
  });
  silence(seconds);
  return moments;
}

/** What the times of the timeline are worth, in words. */
export function timesHint(state: Heard["state"]): string {
  return state === "ready" ? "Calé sur la voix de la vidéo. Appuyez sur un moment pour y aller"
    : state === "listening" ? "Prévu par le script, calage sur la voix en cours…"
    : "Prévu par le script : la vidéo peut être un peu décalée";
}
