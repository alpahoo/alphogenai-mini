/**
 * « Corriger la voix »: one spoken line of a finished video is said again, with the voice heard in that video.
 * Shared by the server and the page: no server module here.
 */
export const TAKES = 3;
export const REF_MIN = 3;
export const REF_MAX = 15;
export const LINE_MAX = 20;
export const TEXT_MAX = 400;
export const SHIFT_MAX = 0.3;
export const GAIN_MAX = 12;

export type Span = { from: number; to: number };
export type SpokenSpan = Span & { role: string; text: string };
export type FixStatus = "waiting" | "working" | "ready" | "save_waiting" | "saving" | "failed" | "cancelled";
export type Take = Span & { doubts: string[] };
export type Choice = Span & { take: number; shift: number; gain_db: number };
/** A correction as the page sees it. */
export type Fix = {
  id: string; line: number; text: string; status: FixStatus; progress: number; takes: Take[]; choice: Choice | null;
  /** The block's current video is the one this correction made. */
  applied: boolean; error: string | null; created_at: string; updated_at: string;
};
export const isOpen = (f: { status: FixStatus }) => ["waiting", "working", "save_waiting", "saving"].includes(f.status);

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const round = (n: number) => Math.round(n * 1000) / 1000;
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** The times of every line, as heard by the page. Null when they cannot be right. */
export function readSpans(value: unknown, count: number, seconds: number): Span[] | null {
  if (!Array.isArray(value) || value.length !== count) return null;
  let cursor = 0;
  const spans: Span[] = [];
  for (const v of value as Partial<Span>[]) {
    if (!finite(v?.from) || !finite(v?.to) || v.from < cursor - 0.01 || v.to <= v.from || v.to > seconds + 2) return null;
    cursor = v.to;
    spans.push({ from: round(Math.max(0, v.from)), to: round(v.to) });
  }
  return spans;
}

/** Where to look for a line: a little wider than heard, but never over its neighbours. */
export function lineWindow(spans: Span[], index: number, seconds: number): Span {
  const { from, to } = spans[index];
  const before = index > 0 ? spans[index - 1].to : 0;
  const after = index < spans.length - 1 ? spans[index + 1].from : seconds;
  return { from: round(Math.max(0, from - Math.min(0.3, Math.max(0, from - before) / 2))), to: round(Math.max(to, to + Math.min(0.3, Math.max(0, after - to) / 2))) };
}

/** The lines that can serve as a voice sample: same person, long enough. The longest first, the faulty line last. */
export function voiceSamples(lines: SpokenSpan[], index: number): number[] {
  const length = (i: number) => lines[i].to - lines[i].from;
  return lines.map((_, i) => i)
    .filter((i) => lines[i].role === lines[index].role && length(i) >= REF_MIN && length(i) <= REF_MAX)
    .sort((a, b) => Number(a === index) - Number(b === index) || length(b) - length(a));
}

/** How a take is laid on the video. Null when a value makes no sense. */
export function readChoice(value: Record<string, unknown>, takes: Take[], seconds: number): Choice | null {
  const { take, shift, from, to, gain_db } = value;
  const picked = finite(take) ? takes[take] : undefined;
  if (!picked || !finite(shift) || !finite(from) || !finite(to) || !finite(gain_db)) return null;
  if (Math.abs(shift) > SHIFT_MAX + 1e-6 || Math.abs(gain_db) > GAIN_MAX || from < 0 || to - from < 0.2 || to > seconds + 2) return null;
  // The part replaced stays around the voice: farther, it would only erase the other person.
  if (from < picked.from - 1 || to > picked.to + 1) return null;
  return { take: take as number, shift: round(shift), from: round(from), to: round(to), gain_db: round(gain_db) };
}
