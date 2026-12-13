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
  if (lines.length === 0) throw new MultishotPlanError("This podcast has no dialogue yet.");
  const limit = Math.min(MODEL_MAX_SECONDS, Math.max(BLOCK_MIN_SECONDS, maxSeconds));

  const groups: { from: number; to: number; seconds: number }[] = [];
  lines.forEach((line, i) => {
    if (!(line.seconds > 0)) throw new MultishotPlanError(`Line ${i + 1} has no usable audio.`);
    const needed = line.seconds + GAP_SECONDS;
    if (Math.ceil(needed) > limit) {
      throw new MultishotPlanError(`Line ${i + 1} lasts ${line.seconds.toFixed(1)} s: split it, the limit is ${limit} s.`);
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
  return groups.map((group, index) => {
    const seconds = Math.max(BLOCK_MIN_SECONDS, Math.ceil(group.seconds));
    // Spread the rounding over the block so the last line is not followed by dead air.
    const stretch = seconds / group.seconds;
    let cursor = 0;
    const planned = lines.slice(group.from, group.to + 1).map((line, offset) => {
      const start = cursor;
      cursor += (line.seconds + GAP_SECONDS) * stretch;
      return { ...line, shot: shots[group.from + offset], start, end: cursor };
    });
    return { index, seconds, lines: planned };
  });
}

/** One clean sample per voice: long enough to carry the timbre, short enough to leave room. */
export function pickVoiceSample(lines: DialogueLine[], role: SpeakerRole): DialogueLine {
  const usable = lines.filter(
    (l) => l.role === role && l.seconds >= VOICE_REF_MIN_SECONDS && l.seconds <= VOICE_REFS_MAX_TOTAL_SECONDS / 2,
  );
  if (usable.length === 0) {
    throw new MultishotPlanError(`The ${role} needs at least one line longer than ${VOICE_REF_MIN_SECONDS} seconds.`);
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
    host: { name: clean(cast.hostName), look: clean(cast.hostLook ?? ""), image: 2, audio: 1 },
    guest: { name: clean(cast.guestName), look: clean(cast.guestLook ?? ""), image: 3, audio: 2 },
  };
  const who = (p: typeof people.host, side: string) => `${p.name} is the person on the ${side}${p.look ? ` (${p.look})` : ""}`;

  const beats = block.lines.map((line) => {
    const speaker = people[line.role];
    const other = people[line.role === "host" ? "guest" : "host"];
    const time = `${line.start.toFixed(1)}-${line.end.toFixed(1)}s`;
    const framing = line.shot === "wide"
      ? "wide shot exactly as Image 1, locked camera"
      : `frontal close-up of ${speaker.name} exactly as Image ${speaker.image}, locked camera`;
    const listening = line.shot === "wide" ? ` ${other.name} listens, mouth closed, looking at the lens.` : "";
    return `${time}: ${framing}. ${speaker.name} speaks to the lens in the voice from Audio ${speaker.audio}: "${clean(line.text)}"${listening}`;
  });

  return [
    `A ${block.seconds}-second photorealistic two-host video podcast.`,
    `Image 1 is the wide shot of the set with both hosts: ${who(people.host, "left")}, ${who(people.guest, "right")}.`,
    `Image 2 is the close-up framing of ${people.host.name}. Image 3 is the close-up framing of ${people.guest.name}.`,
    "There is only one camera, straight in front of the hosts. In every shot the speaker faces the camera and looks straight into the lens, talking directly to the viewer, eyes locked on the lens from the first word to the last, exactly the gaze of Images 1, 2 and 3. No side angle, no three-quarter view, nobody looks off-camera.",
    "Keep faces, clothes, background and warm light exactly as in the images.",
    `Audio 1 is the voice of ${people.host.name} and Audio 2 is the voice of ${people.guest.name}: use them for the voices only. Both speak ${language} with exactly these voices and say only the quoted lines, word for word, natural podcast delivery, tight lip sync.`,
    beats.join(" Hard cut. "),
    "Audio: only their two voices, clear and close, quiet studio room tone. No music, no subtitles, no on-screen text.",
  ].join(" ");
}

export const planSeconds = (blocks: { seconds: number }[]) => blocks.reduce((sum, b) => sum + b.seconds, 0);

/** Whole cents, rounded up: money is never compared as a float. */
export const costCents = (seconds: number, centsPerSecond: number) => Math.ceil(seconds * centsPerSecond - 1e-9);
