/**
 * When each line of a script is really spoken in a finished take. The model follows the script's times only
 * roughly, so the times are read from the sound: loud parts are matched, in order, to the expected lines.
 * No server module here: it runs in the browser, for free.
 */
export interface ExpectedLine { text: string; /** Times written in the script. */ from: number; to: number }
export interface HeardLine { from: number; to: number }

const STEP = 0.05; // seconds per frame
const FAR = 15; // seconds
const PAUSE_COST = 5; // per second of pause inside a line

/** How much each 50 ms sounds like a voice: above 0 for speech, below for silence and room tone. */
export function voiceScore(samples: Float32Array, rate: number): Float32Array {
  const size = Math.round(rate * STEP);
  const count = Math.floor(samples.length / size);
  // Keep roughly 250 to 3500 Hz, where voices are: one-pole filters are enough here.
  const low = 1 - Math.exp((-2 * Math.PI * 250) / rate), high = 1 - Math.exp((-2 * Math.PI * 3500) / rate);
  const level = new Float32Array(count);
  let a = 0, b = 0;
  for (let f = 0; f < count; f++) {
    let sum = 0;
    for (let i = f * size; i < (f + 1) * size; i++) {
      a += low * (samples[i] - a);
      b += high * (samples[i] - a - b);
      sum += b * b;
    }
    level[f] = 10 * Math.log10(sum / size + 1e-10);
  }
  const sorted = Float32Array.from(level).sort();
  const quiet = sorted[Math.floor(count * 0.2)] ?? 0, loud = sorted[Math.floor(count * 0.95)] ?? 0;
  const range = loud - quiet;
  // Nothing stands out: no voice to follow.
  if (range < 10) return new Float32Array(count).fill(-1);
  return level.map((v) => Math.max(-1, Math.min(1, ((v - quiet) / range - 0.45) * 2.5)));
}

/** Usual seconds to say a line. */
const spokenSeconds = (text: string) => 0.25 + text.replace(/[^\p{L}\p{N}]/gu, "").length / 15;

/** The real times of the lines, in order, or null when the sound does not allow a serious answer. */
export function alignLines(score: Float32Array, lines: ExpectedLine[]): HeardLine[] | null {
  // An actor may pause at a comma: each part of a line is placed by itself, then the line is put back together.
  const parts = lines.flatMap((line, index) => (line.text.match(/[^,.;:?!…]+[,.;:?!…]*/g) ?? [line.text])
    .filter((text, i) => i === 0 || /[\p{L}\p{N}]/u.test(text)).map((text, i) => ({ ...line, text, index, first: i === 0 })));
  const times = alignParts(score, parts);
  return times && lines.map((_, index) => {
    const own = times.filter((_t, i) => parts[i].index === index);
    return { from: own[0].from, to: own[own.length - 1].to };
  });
}

function alignParts(score: Float32Array, lines: (ExpectedLine & { first: boolean })[]): HeardLine[] | null {
  const T = score.length, N = lines.length;
  if (!N || !T || !score.some((v) => v > 0)) return null;
  const sum = new Float64Array(T + 1);
  for (let t = 0; t < T; t++) sum[t + 1] = sum[t] + score[t];
  const best = new Float64Array(T + 1), from: Int32Array[] = [];
  // Before the first line: speech left out costs as much as it would have earned.
  for (let t = 0; t <= T; t++) best[t] = -sum[t];
  for (let n = 0; n < N; n++) {
    const usual = spokenSeconds(lines[n].text);
    const shortest = Math.max(3, Math.round((usual * 0.45) / STEP)), longest = Math.round((usual * 2.2 + 0.6) / STEP);
    const unusual = Float64Array.from({ length: longest + 1 }, (_, d) => 6 * Math.log((d * STEP) / usual) ** 2);
    // Nothing so far from the script's times could win: not worth trying.
    const first = Math.max(shortest, Math.floor((lines[n].from - FAR) / STEP)), last = Math.min(T, Math.ceil((lines[n].to + FAR) / STEP));
    const ended = new Float64Array(T + 1).fill(-Infinity), start = new Int32Array(T + 1).fill(-1);
    for (let e = first; e <= last; e++) for (let d = shortest; d <= longest && d <= e; d++) {
      const s = e - d;
      if (best[s] === -Infinity) continue;
      const late = Math.max(0, lines[n].from - s * STEP, e * STEP - lines[n].to);
      const value = best[s] + sum[e] - sum[s] - unusual[d] - 1.2 * late * late;
      if (value > ended[e]) { ended[e] = value; start[e] = s; }
    }
    // Then a silence of any length, two frames at least before another line.
    const next = new Float64Array(T + 1).fill(-Infinity), keep = new Int32Array(T + 1).fill(-1);
    // Inside a line, the longer the pause, the less likely.
    const inside = n < N - 1 && !lines[n + 1].first;
    const gap = n < N - 1 && !inside ? 2 : 0, cost = inside ? PAUSE_COST * STEP : 0;
    let top = -Infinity, at = -1;
    for (let t = gap; t <= T; t++) {
      const v = ended[t - gap] + sum[t - gap] + cost * (t - gap);
      if (v > top) { top = v; at = t - gap; }
      if (at >= 0) { next[t] = top - sum[t] - cost * t; keep[t] = at; }
    }
    from.push(start, keep);
    best.set(next);
  }
  if (best[T] === -Infinity) return null;
  const heard: HeardLine[] = [];
  let t = T;
  for (let n = N - 1; n >= 0; n--) {
    const e = from[2 * n + 1][t], s = from[2 * n][e];
    heard.unshift({ from: s * STEP, to: e * STEP });
    t = s;
  }
  return heard;
}
