/**
 * Multi-shot podcast planning (admin only).
 *
 * Pure logic, no network and no money: turns a podcast's dialogue into blocks
 * the video model can render in one go (45 s max), picks a camera shot per line,
 * and writes the prompt. The spending rules live in the API route.
 */

export type SpeakerRole = "host" | "guest";
export type Shot = "wide" | "host" | "guest";

/** Hard limits of the model (fal schema, read 2026-12-11). */
export const MODEL_MIN_SECONDS = 2;
export const MODEL_MAX_SECONDS = 45;
export const VOICE_REF_MIN_SECONDS = 2;
export const VOICE_REFS_MAX_TOTAL_SECONDS = 45;

/** Below this the model has no room to play a line naturally. */
const BLOCK_MIN_SECONDS = 4;
const GAP_SECONDS = 0.35;
export const BLOCK_CHOICES = [15, 30, 45] as const;
export const DEFAULT_BLOCK_SECONDS = 30;

/** 480p list price. The launch discount is ignored on purpose: quotes must never be too low. */
export const DEFAULT_CENTS_PER_SECOND = 5;
export const DEFAULT_MAX_CENTS_PER_RUN = 350;

export interface DialogueLine {
  id: string;
  role: SpeakerRole;
  text: string;
  seconds: number;
  audioUrl: string;
}

export interface PlannedLine extends DialogueLine {
  shot: Shot;
  start: number;
  end: number;
}

export interface PlannedBlock {
  index: number;
  seconds: number;
  lines: PlannedLine[];
}

export class MultishotPlanError extends Error {}

/**
 * Adjacent lines never share a shot, so every line change is a real camera cut
 * and two blocks can be joined without a jump in the picture.
 */
export function assignShots(lines: { role: SpeakerRole }[], blockStarts: Set<number>): Shot[] {
  const shots: Shot[] = [];
  lines.forEach((line, i) => {
    const previous = shots[i - 1];
    const wantsWide = i === 0 || i === lines.length - 1 || blockStarts.has(i);
    let shot: Shot = wantsWide ? "wide" : line.role;
    if (shot === previous) shot = shot === "wide" ? line.role : "wide";
    shots.push(shot);
  });
  return shots;
}

export function planBlocks(lines: DialogueLine[], maxSeconds: number): PlannedBlock[] {
  if (lines.length === 0) throw new MultishotPlanError("Ce podcast n'a pas encore de dialogue.");
  const limit = Math.min(MODEL_MAX_SECONDS, Math.max(BLOCK_MIN_SECONDS, maxSeconds));

  const groups: { from: number; to: number; seconds: number }[] = [];
  lines.forEach((line, i) => {
    if (!(line.seconds > 0)) throw new MultishotPlanError(`La réplique ${i + 1} n'a pas de son utilisable.`);
    const needed = line.seconds + GAP_SECONDS;
    if (Math.ceil(needed) > limit) {
      throw new MultishotPlanError(`La réplique ${i + 1} dure ${line.seconds.toFixed(1)} s : coupez-la en deux, la limite est de ${limit} s.`);
    }
    const current = groups[groups.length - 1];
    if (current && Math.ceil(current.seconds + needed) <= limit) {
      current.to = i;
      current.seconds += needed;
    } else {
      groups.push({ from: i, to: i, seconds: needed });
    }
  });

  const shots = assignShots(lines, new Set(groups.map((g) => g.from)));
  return groups.map((group, index) =>
    layoutBlock(index, lines.slice(group.from, group.to + 1).map((line, offset) => ({ ...line, shot: shots[group.from + offset] }))));
}

/** Timings of one block. Used by the plan and again after an edit of the text. */
export function layoutBlock(index: number, lines: (DialogueLine & { shot: Shot })[]): PlannedBlock {
  const total = lines.reduce((sum, l) => sum + l.seconds + GAP_SECONDS, 0);
  const seconds = Math.max(BLOCK_MIN_SECONDS, Math.ceil(total - 1e-9));
  if (seconds > MODEL_MAX_SECONDS) {
    throw new MultishotPlanError(`Le bloc ${index + 1} durerait ${seconds} s : la limite est de ${MODEL_MAX_SECONDS} s. Raccourcissez le texte.`);
  }
  // Spread the rounding over the block so the last line is not followed by dead air.
  const stretch = seconds / total;
  let cursor = 0;
  const planned = lines.map((line) => {
    const start = cursor;
    cursor += (line.seconds + GAP_SECONDS) * stretch;
    return { ...line, start, end: cursor };
  });
  return { index, seconds, lines: planned };
}

export const MAX_LINE_CHARS = 600;

/** A line typed by the admin: one paragraph, not empty, not huge. */
export function cleanLineText(value: unknown, label: string): string {
  const text = typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text) throw new MultishotPlanError(`${label} : le texte est vide.`);
  if (text.length > MAX_LINE_CHARS) throw new MultishotPlanError(`${label} : texte trop long (${MAX_LINE_CHARS} caractères au maximum).`);
  return text;
}

/**
 * Speaking time of an edited line, from the measured time of the original text:
 * the same voice keeps the same pace. Letters and digits only, so punctuation does not count.
 */
export function estimateSeconds(original: { text: string; seconds: number }, text: string): number {
  if (text === original.text) return original.seconds;
  const count = (t: string) => Math.max(1, (t.match(/[\p{L}\p{N}]/gu) ?? []).length);
  return Math.max(0.8, Math.round(original.seconds * (count(text) / count(original.text)) * 10) / 10);
}

/** One clean sample per voice: long enough to carry the timbre, short enough to leave room. */
export function pickVoiceSample(lines: DialogueLine[], role: SpeakerRole): DialogueLine {
  const usable = lines.filter(
    (l) => l.role === role && l.seconds >= VOICE_REF_MIN_SECONDS && l.seconds <= VOICE_REFS_MAX_TOTAL_SECONDS / 2,
  );
  if (usable.length === 0) {
    throw new MultishotPlanError(`${role === "host" ? "L'animateur" : "L'invité"} doit avoir au moins une réplique de plus de ${VOICE_REF_MIN_SECONDS} secondes.`);
  }
  return usable.reduce((best, l) => (Math.abs(l.seconds - 8) < Math.abs(best.seconds - 8) ? l : best));
}

const LANGUAGE_NAMES: Record<string, string> = {
  fr: "French", en: "English", es: "Spanish", de: "German", it: "Italian", pt: "Portuguese", nl: "Dutch",
};

function clean(value: string): string {
  return value.replace(/\s+/g, " ").replace(/["“”]/g, "'").trim();
}

export interface PromptCast {
  language: string;
  hostName: string;
  guestName: string;
  hostLook?: string;
  guestLook?: string;
}

/** Image 1 = wide, Image 2 = host close-up, Image 3 = guest close-up. Audio 1 = host, Audio 2 = guest. */
export function buildBlockPrompt(block: PlannedBlock, cast: PromptCast): string {
  const language = LANGUAGE_NAMES[cast.language.slice(0, 2)] ?? cast.language;
  const people = {
    host: { name: clean(cast.hostName), look: clean(cast.hostLook ?? ""), side: "left", image: 2, audio: 1 },
    guest: { name: clean(cast.guestName), look: clean(cast.guestLook ?? ""), side: "right", image: 3, audio: 2 },
  };
  type Person = typeof people.host;
  const who = (p: Person) => `${p.name} is the person on the ${p.side}${p.look ? ` (${p.look})` : ""}`;
  const tag = (p: Person) => `${p.name} (on the ${p.side}${p.look ? `, ${p.look}` : ""})`;

  const beats = block.lines.map((line, i) => {
    const speaker = people[line.role];
    const other = people[line.role === "host" ? "guest" : "host"];
    const time = `${line.start.toFixed(1)}-${line.end.toFixed(1)}s`;
    const reply = i > 0 && block.lines[i - 1].role !== line.role ? `, answering ${other.name}` : "";
    if (line.shot === "wide") {
      return `${time}: wide shot exactly as Image 1, locked camera. ${tag(speaker)} turns the head toward ${other.name} and talks to ${other.name} with the voice of Audio ${speaker.audio}${reply}, with a quick glance at the lens now and then: "${clean(line.text)}" Only ${speaker.name}'s lips move. ${other.name} turns the head toward ${speaker.name}, looks at ${speaker.name} and listens, a small nod, a light smile, mouth closed.`;
    }
    return `${time}: frontal close-up of ${tag(speaker)} exactly as Image ${speaker.image}, locked camera. ${speaker.name} speaks with the voice of Audio ${speaker.audio}${reply}, mostly to the lens, glancing now and then toward ${other.name}, off-screen to the ${other.side} of the frame, lively face and natural head movement: "${clean(line.text)}"`;
  });

  return [
    `A ${block.seconds}-second photorealistic two-host video podcast.`,
    `Image 1 is the wide shot of the set with both hosts: ${who(people.host)}, ${who(people.guest)}.`,
    `Image 2 is the close-up framing of ${people.host.name}. Image 3 is the close-up framing of ${people.guest.name}.`,
    "There is only one camera, straight in front of the hosts, and it never moves. The hosts stay seated exactly where they are in the images, bodies facing the camera; only their heads and eyes turn. They are having a real conversation with each other: in the wide shot they look at each other while talking and listening; in a close-up the speaker talks mostly to the lens and glances at the other host now and then. Faces always stay clearly visible, never in profile, never turned away.",
    "Keep faces, clothes, background and warm light exactly as in the images.",
    `Audio 1 is the voice of ${people.host.name}, the person on the left. Audio 2 is the voice of ${people.guest.name}, the person on the right. Use them for the voices only and never swap them: every line of ${people.host.name} is in the voice of Audio 1, every line of ${people.guest.name} in the voice of Audio 2, from the very first word. Both speak ${language} and say only the quoted lines, word for word, tight lip sync.`,
    "A warm, lively conversation between two people who enjoy talking together: each line follows the previous one naturally, with a relaxed rhythm.",
    beats.join(" Hard cut. "),
    "Audio: only their two voices, clear and close, quiet studio room tone. No music, no subtitles, no on-screen text.",
  ].join(" ");
}

export const planSeconds = (blocks: { seconds: number }[]) => blocks.reduce((sum, b) => sum + b.seconds, 0);

/** Whole cents, rounded up: money is never compared as a float. */
export const costCents = (seconds: number, centsPerSecond: number) => Math.ceil(seconds * centsPerSecond - 1e-9);
