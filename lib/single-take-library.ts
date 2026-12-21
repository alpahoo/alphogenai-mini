/**
 * The reference bible of the single-take page: every character, costume, prop, set and place of a
 * project, each with its own sharp images, gathered step by step before the script is written.
 *
 * Why (shoot of "Porte 12", 2026-12-21): what the model has not seen, it invents. A hand came out
 * lighter than the face because no image showed the hands; a badge carried a stranger's photo
 * because the badge had no reference; a board mixing several faces made the character look into
 * the lens. So: one subject per entry, one face per image, and the script calls each entry by name.
 *
 * The script stays plain text. An entry is called with "@name" ("a @glass in his hand"); a
 * character is also called by its name in capitals. Only the images of the entries the script
 * calls are sent, in the order of their first call: Image1, Image2… The server then writes
 * "glass (Image3)" in place of "@glass" (see `resolveMentions` in single-take.ts).
 *
 * Everything here is pure: the page keeps the bible in the browser (localStorage).
 */
import { MAX_IMAGES, MAX_NOTE, type TakeReference } from "./single-take";

export const REF_KINDS = ["set", "character", "costume", "prop", "place"] as const;
export type RefKind = (typeof REF_KINDS)[number];

/** One image of an entry: "VINCENT, profile". `skip`: kept in the bible but not sent with this take. */
export interface BibleShot { id: string; label: string; url: string; note: string; skip?: boolean }
/** `name` is the tag the script uses: "VINCENT", "glass", "office". */
export interface BibleEntry { id: string; kind: RefKind; name: string; shots: BibleShot[] }
export interface Bible { project: string; entries: BibleEntry[] }

export interface BibleStep {
  kind: RefKind | "voices";
  short: string;
  title: string;
  why: string;
  /** What went wrong on the shoot without it. */
  lesson: string;
  checks: string[];
  /** The images suggested for each entry of this kind. */
  shots: string[];
  /** The name suggested for the first entry. */
  example: string;
  /** What to write in "what to take from it", as an example. */
  noteExample: string;
}

export const BIBLE_STEPS: BibleStep[] = [
  {
    kind: "set", short: "Set", title: "The set, and the objects that live in it",
    why: "Start wide: the whole set in its real light, then everything that stays in frame. The model keeps what it has seen.",
    lesson: "what the model has not seen, it invents, and differently in every take.",
    checks: ["The whole set, wide", "The reverse angle", "The light and the time of day", "Each object that stays in frame"],
    shots: ["Wide", "Reverse", "Light", "Objects"], example: "office", noteExample: "the security office at night: desk, screens, cold light from the ceiling",
  },
  {
    kind: "character", short: "Characters", title: "Each character, from every angle",
    why: "One character per image, sharp, in the light of the set. Face, profile, body, and the hands: they are often in shot.",
    lesson: "a hand came out lighter than the face because no image showed the hands. And a board mixing several faces made the character look into the lens.",
    checks: ["Face from the front, three quarters and in profile", "Full body", "The hands, same skin and light as the face", "Never several faces on one image"],
    shots: ["Front", "3/4", "Profile", "Full body", "Hands"], example: "VINCENT", noteExample: "his face, short grey hair, tired eyes, dark skin, same skin tone on the hands",
  },
  {
    kind: "costume", short: "Costumes", title: "Clothes, as they must stay",
    why: "The outfit worn, and on its own: colour, fabric, collar, buttons. The model changes a jacket as easily as a face.",
    lesson: "a costume only held from one take to the next once it had its own reference.",
    checks: ["The outfit worn, front and back", "A close-up of the fabric and colour", "Details: collar, tie, shoes"],
    shots: ["Worn", "Back", "Fabric", "Details"], example: "suit", noteExample: "VINCENT's navy suit, matte wool, white shirt, no tie",
  },
  {
    kind: "prop", short: "Props", title: "Key props: badge, radio, glass…",
    why: "Every object a character touches or looks at. Show it alone, sharp, from the side the camera sees, then in the hand at its real size.",
    lesson: "the badge carried the photo of a stranger, because the badge had no reference.",
    checks: ["Each prop alone, on a plain background", "The side the camera sees (a badge: with its real photo)", "In the hand, at the right size"],
    shots: ["Alone", "Camera side", "In hand"], example: "badge", noteExample: "the airport badge: THEO's photo on the left, blue strip, white lanyard",
  },
  {
    kind: "place", short: "Places", title: "Other places the shot shows",
    why: "Through a door, a window or a screen: what is seen behind the characters, and the outside light.",
    lesson: "background places with no reference changed from one part of the scene to the next.",
    checks: ["What is seen through the door or the window", "The corridor, the street, the outside", "Weather and time, when visible"],
    shots: ["Wide", "Seen from the set", "Detail"], example: "walkway", noteExample: "the gate 12 walkway seen through the glass door, empty, at night",
  },
  {
    kind: "voices", short: "Voices", title: "Voices, one per character",
    why: "One person speaking alone, without music, 5 to 20 seconds. Name each voice exactly as in the script.",
    lesson: "the voices held from the first word once each one carried the name used in the script.",
    checks: ["One recording per speaking character", "The same name, accents and capitals as in the script", "Each voice is yours, or its owner agreed"],
    shots: [], example: "", noteExample: "",
  },
];

export const KIND_LABEL: Record<RefKind, string> = { set: "set", character: "character", costume: "costume", prop: "prop", place: "place" };

export const MAX_NAME = 30;
export const EMPTY_BIBLE: Bible = { project: "", entries: [] };

export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The tag of an entry: letters, digits, "_" and "-" only, so "@name" ends where the name ends. */
export const tagName = (s: string) => s.trim().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}_-]/gu, "").slice(0, MAX_NAME);
export const shotsWithImage = (e: BibleEntry) => e.shots.filter((s) => s.url.trim());

const QUOTE = /"[^"]*"|«[^»]*»|“[^”]*”/g;
/** The script with its spoken words blanked out (same length, so indexes stay right). */
export const unquoted = (script: string) => script.replace(QUOTE, (m) => " ".repeat(m.length));
/** "@glass", "@VINCENT", "@gate-12". */
export const MENTION = /(?<![\p{L}\p{N}_@])@([\p{L}\p{N}_-]+)/gu;
const word = (name: string) => new RegExp(`(?<![\\p{L}\\p{N}_@-])${escape(name)}(?![\\p{L}\\p{N}_-])`, "gu");

export function findEntry(bible: Bible, name: string): BibleEntry | undefined {
  return bible.entries.find((e) => fold(e.name) === fold(name));
}

export interface Call { entry: BibleEntry; at: number }

/** The entries the script calls, in the order of their first call: "@name" anywhere outside the spoken words, or a character's name in capitals. */
export function calledEntries(bible: Bible, script: string): Call[] {
  const text = unquoted(script);
  const first = new Map<string, number>();
  for (const m of text.matchAll(MENTION)) {
    const e = findEntry(bible, m[1]);
    if (e && !first.has(e.id)) first.set(e.id, m.index);
  }
  for (const e of bible.entries) {
    if (e.kind !== "character" || !e.name.trim()) continue;
    const m = word(e.name.toUpperCase()).exec(text);
    if (m && m.index < (first.get(e.id) ?? Infinity)) first.set(e.id, m.index);
  }
  return [...first].map(([id, at]) => ({ entry: bible.entries.find((e) => e.id === id)!, at })).sort((a, b) => a.at - b.at);
}

/** The images sent with the take, in order. Their `name` lets the server write "glass (Image3)". */
export interface SentImage extends TakeReference { name: string; entryId: string; shotId: string; label: string }

const shotNote = (e: BibleEntry, s: BibleShot) => {
  const own = s.note.trim().replace(/\s+/g, " ");
  return `${e.name}, ${s.label.toLowerCase()}${own ? `: ${own}` : ""}`.slice(0, MAX_NOTE);
};

export function sentImages(bible: Bible, script: string): SentImage[] {
  return calledEntries(bible, script).flatMap(({ entry }) => shotsWithImage(entry).filter((s) => !s.skip)
    .map((s) => ({ url: s.url.trim(), note: shotNote(entry, s), name: entry.name, entryId: entry.id, shotId: s.id, label: s.label })));
}

/** True when the images of the bible and the other images together are more than the model takes. */
export const tooManyImages = (count: number) => count > MAX_IMAGES;

/* ---------- What the script talks about without a reference ---------- */

/** Common things a script names, in English (the script is in English; only quoted words are in the spoken language). */
const LEXICON: Record<string, RefKind> = Object.fromEntries([
  ...["glass", "cup", "mug", "bottle", "badge", "card", "radio", "walkie-talkie", "phone", "smartphone", "gun", "pistol", "knife", "key", "keys",
    "bag", "handbag", "briefcase", "wallet", "passport", "ticket", "folder", "document", "letter", "envelope", "pen", "notebook",
    "laptop", "tablet", "wristwatch", "necklace", "earrings", "bracelet", "glasses", "sunglasses", "umbrella", "cigarette", "lighter",
    "book", "photo", "photograph", "flashlight", "torch", "suitcase", "backpack", "headset", "earpiece", "microphone",
    "handcuffs", "lanyard", "coffee", "tray", "box", "parcel", "flower", "flowers", "bouquet", "candle", "remote", "newspaper", "map",
    "coin", "money", "banknote", "baton", "helmet", "mask", "plate", "teddy", "toy"].map((w) => [w, "prop" as RefKind]),
  ...["suit", "jacket", "coat", "shirt", "tie", "uniform", "dress", "skirt", "trousers", "jeans", "hoodie", "sweater", "jumper", "vest",
    "scarf", "gloves", "boots", "shoes", "sneakers", "trainers", "cap", "hat", "beret", "apron", "overalls", "raincoat", "blouse",
    "t-shirt", "cardigan", "belt"].map((w) => [w, "costume" as RefKind]),
  ...["corridor", "hallway", "street", "airport", "gate", "walkway", "terminal", "runway", "tarmac", "station", "platform", "bar",
    "restaurant", "garden", "beach", "stairs", "staircase", "stairwell", "elevator", "parking", "garage", "rooftop",
    "balcony", "lobby", "church", "hospital", "classroom", "bedroom", "bathroom", "kitchen", "car", "taxi", "bus", "train", "plane",
    "alley", "forest", "road", "courtyard", "warehouse", "office", "shop", "store", "hall"].map((w) => [w, "place" as RefKind]),
]);
/** Furniture and walls: covered by any reference of the set. */
const SET_OBJECTS = new Set(["desk", "chair", "table", "door", "window", "lamp", "wall", "walls", "floor", "ceiling", "screen", "screens",
  "monitor", "monitors", "computer", "sofa", "couch", "bed", "shelf", "shelves", "curtain", "curtains", "counter", "cabinet", "mirror", "clock"]);
/** Capitals that are not names. */
const NOT_NAMES = new Set(["WHO", "SPEAKS", "FRAMING", "SCENE", "AUDIO", "CAMERA", "VOICES", "REFERENCES", "THE", "AND", "NOT", "NEVER",
  "ONE", "TWO", "NO", "OK", "TV", "ID", "AI", "START", "END", "CUT", "INT", "EXT", "POV", "OS", "VO", "ONLY", "EXACTLY", "ALL", "ALONE",
  "SILENCE", "NOBODY", "NOTHING", "OFF", "ON", "OUT", "IN", "UP", "DOWN", "CLOSE", "WIDE", "SHOT", "FRAME", "TAKE", "ONCE", "TWICE", "BEFORE",
  "AFTER", "THEN", "STILL", "CLOSED", "LIPS", "MOUTH", "VERY", "SLOW", "SLOWLY", "DO", "DOES", "DON'T", "WITHOUT", "WITH", "IMAGE", "SFX", "MUSIC"]);

const singular = (w: string) => (LEXICON[w] || SET_OBJECTS.has(w) ? w : w.endsWith("es") && LEXICON[w.slice(0, -2)] ? w.slice(0, -2) : w.endsWith("s") && (LEXICON[w.slice(0, -1)] || SET_OBJECTS.has(w.slice(0, -1))) ? w.slice(0, -1) : w);

export interface BibleWarning {
  id: string;
  /** "missing": nothing in the bible. "unknown": "@name" names no entry. "link": an entry exists but the script does not call it. */
  level: "missing" | "unknown" | "link";
  word: string;
  /** "4-7s", or "" before the first timed moment. */
  moment: string;
  kind: RefKind;
  text: string;
  /** "add": create the entry in the bible. "link": write "@name" at its first mention. */
  fix: { label: string; action: "add" | "link"; name: string; kind: RefKind };
}

const TIMED = /^\s*(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*s?\s*:/;
function momentAt(script: string, at: number): string {
  let moment = "";
  let pos = 0;
  for (const line of script.split("\n")) {
    if (pos > at) break;
    const t = TIMED.exec(line);
    if (t) moment = `${t[1]}-${t[2]}s`;
    pos += line.length + 1;
  }
  return moment;
}

/** Does any entry already show this thing: by its name, its images' labels or its notes? */
function covered(bible: Bible, w: string): boolean {
  const re = word(w);
  return bible.entries.some((e) => {
    const shown = shotsWithImage(e);
    return (fold(e.name) === w && shown.length > 0) || shown.some((s) => { re.lastIndex = 0; return re.test(fold(`${s.label} ${s.note}`)); });
  });
}

/**
 * What the script (and the scene) talk about without a precise reference. Advice only.
 * `names`: the characters already known to the page (voices, capitals of the scene).
 */
export function bibleWarnings(bible: Bible, script: string, names: string[] = []): BibleWarning[] {
  const out: BibleWarning[] = [];
  const text = unquoted(script);
  const seen = new Set<string>();
  const where = (at: number) => { const m = momentAt(script, at); return m ? ` (${m})` : ""; };

  // "@name" with no entry.
  for (const m of text.matchAll(MENTION)) {
    const name = m[1];
    if (findEntry(bible, name) || seen.has(fold(name))) continue;
    seen.add(fold(name));
    const kind = LEXICON[singular(fold(name))] ?? (name === name.toUpperCase() && /\p{L}/u.test(name) ? "character" : "prop");
    out.push({ id: `unknown-${fold(name)}`, level: "unknown", word: name, moment: momentAt(script, m.index), kind,
      text: `@${name}${where(m.index)} names nothing in the bible: no image will be sent for it.`,
      fix: { label: `Add ${name} to the bible`, action: "add", name, kind } });
  }

  // Characters in capitals with no entry.
  const capitals = [...text.matchAll(/(?<![\p{L}@])\p{Lu}[\p{Lu}'’-]{2,}(?!\p{L})/gu)].filter((m) => !NOT_NAMES.has(m[0]));
  const people = new Map<string, number>();
  for (const m of capitals) {
    const name = m[0].replace(/['’-]+$/, "");
    if (name.length > 2 && !NOT_NAMES.has(name) && !people.has(name)) people.set(name, m.index);
  }
  for (const n of names) if (!people.has(n) && n.trim()) people.set(n, -1);
  for (const [name, at] of people) {
    const e = findEntry(bible, name);
    if ((e && shotsWithImage(e).length) || seen.has(fold(name))) continue;
    seen.add(fold(name));
    out.push({ id: `character-${fold(name)}`, level: "missing", word: name, moment: at >= 0 ? momentAt(script, at) : "", kind: "character",
      text: `${name}${at >= 0 ? where(at) : ""} has no image in the bible: the model will invent the face, the hands and the clothes, and they may change between takes. Even off camera, a shoulder or a hand at the edge of the frame needs one.`,
      fix: { label: `Add ${name} to the bible`, action: "add", name, kind: "character" } });
  }

  // Things of the lexicon.
  const hasSet = bible.entries.some((e) => e.kind === "set" && shotsWithImage(e).length > 0);
  const called = new Set(calledEntries(bible, script).map((c) => c.entry.id));
  for (const m of fold(text).matchAll(/(?<![\p{L}\p{N}_@-])[\p{L}][\p{L}-]*(?![\p{L}\p{N}_-])/gu)) {
    const w = singular(m[0]);
    if (seen.has(w)) continue;
    if (SET_OBJECTS.has(w)) {
      if (hasSet || covered(bible, w)) continue;
      seen.add(w);
      out.push({ id: `set-${w}`, level: "missing", word: w, moment: momentAt(script, m.index), kind: "set",
        text: `"${w}"${where(m.index)} is part of the set, and the bible has no image of the set: add one, wide, in its real light.`,
        fix: { label: "Add the set to the bible", action: "add", name: "set", kind: "set" } });
      continue;
    }
    const kind = LEXICON[w];
    if (!kind) continue;
    seen.add(w);
    const e = findEntry(bible, w);
    if (e && shotsWithImage(e).length) {
      if (called.has(e.id)) continue;
      out.push({ id: `link-${w}`, level: "link", word: w, moment: momentAt(script, m.index), kind: e.kind,
        text: `"${w}"${where(m.index)} has a reference in the bible, but the script does not call it, so its image is not sent. Write @${e.name}.`,
        fix: { label: `Write @${e.name} here`, action: "link", name: e.name, kind: e.kind } });
      continue;
    }
    if (covered(bible, w)) continue;
    out.push({ id: `missing-${w}`, level: "missing", word: w, moment: momentAt(script, m.index), kind,
      text: `"${w}"${where(m.index)} has no reference: the model will invent it, and it may change from take to take. Add a precise one${kind === "prop" ? ": alone, sharp, from the side the camera sees" : ""}.`,
      fix: { label: e ? `Add an image of ${e.name}` : `Add ${w} to the bible`, action: "add", name: e?.name ?? w, kind: e?.kind ?? kind } });
  }
  return out;
}

/** Writes "@name" at the first mention of `name` outside the spoken words. The script is unchanged when there is none. */
export function linkMention(script: string, name: string): string {
  const text = unquoted(script);
  const target = fold(name);
  const candidate = /(?<![\p{L}\p{N}_@-])[\p{L}\p{N}_-]+(?![\p{L}\p{N}_-])/gu;
  let match: RegExpExecArray | null;
  let found: RegExpExecArray | null = null;
  while ((match = candidate.exec(text))) {
    const value = fold(match[0]);
    if (value === target || value === `${target}s` || value === `${target}es`) {
      found = match;
      break;
    }
  }
  if (!found) return script;
  const tag = tagName(name);
  return `${script.slice(0, found.index)}@${tag}${script.slice(found.index + found[0].length)}`;
}

/* ---------- Building and storing the bible ---------- */

let counter = 0;
export const newId = () => `${Date.now().toString(36)}${(counter++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A new entry with the shots suggested for its kind, all empty. */
export function newEntry(kind: RefKind, name: string): BibleEntry {
  const step = BIBLE_STEPS.find((s) => s.kind === kind)!;
  return { id: newId(), kind, name: tagName(name), shots: step.shots.map((label) => ({ id: newId(), label, url: "", note: "" })) };
}

/** Shots with an image, and shots suggested, over the whole bible. */
export function bibleProgress(bible: Bible): { filled: number; total: number } {
  const shots = bible.entries.flatMap((e) => e.shots);
  return { filled: shots.filter((s) => s.url.trim()).length, total: shots.length };
}

export const STORAGE_KEY = "single-take-bible:v1";
export interface StoredBibles { current: string; projects: Record<string, Bible> }

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** Reads what the browser kept. Anything malformed is dropped, never thrown. */
export function readStoredBibles(raw: string | null): StoredBibles {
  const empty: StoredBibles = { current: "", projects: {} };
  if (!raw) return empty;
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return empty; }
  if (!data || typeof data !== "object") return empty;
  const d = data as Record<string, unknown>;
  const projects: Record<string, Bible> = {};
  for (const [project, b] of Object.entries((d.projects && typeof d.projects === "object" ? d.projects : {}) as Record<string, unknown>)) {
    const entries = Array.isArray((b as Bible)?.entries) ? (b as Bible).entries : [];
    projects[project.slice(0, 80)] = {
      project: project.slice(0, 80),
      entries: entries.flatMap((e): BibleEntry[] => {
        if (!e || typeof e !== "object" || !REF_KINDS.includes(e.kind)) return [];
        const shots = (Array.isArray(e.shots) ? e.shots : []).flatMap((s): BibleShot[] => (s && typeof s === "object"
          ? [{ id: str(s.id, 40) || newId(), label: str(s.label, 40) || "Image", url: str(s.url, 1000), note: str(s.note, MAX_NOTE), ...(s.skip === true ? { skip: true } : {}) }]
          : []));
        return [{ id: str(e.id, 40) || newId(), kind: e.kind, name: tagName(str(e.name, MAX_NAME)), shots }];
      }),
    };
  }
  const current = str(d.current, 80);
  return { current: projects[current] ? current : Object.keys(projects)[0] ?? "", projects };
}
