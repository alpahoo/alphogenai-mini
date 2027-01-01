/**
 * The director's assistant of the single-take page: advice only, never a gate.
 *
 * It applies the method of the take judged perfect on 2026-12-21 (Porte 12, take 9192b1ed):
 *  - every spoken line names who says it, in the script itself;
 *  - while the person off camera speaks, the person on screen keeps the lips closed and still,
 *    and no mouth movement is written in that moment;
 *  - each spoken line is in quotation marks once;
 *  - the acting is described moment by moment (gaze, head, eyes, mouth, breathing, silences);
 *  - the script ends with WHO SPEAKS and FRAMING;
 *  - the voices have exactly the names of the script;
 *  - three sharp images at most, each attitude image called at its moment, no reference video.
 *
 * `directorNotes` is pure and runs in the page as the form changes. `directorMessages` and
 * `parseDirectorReply` frame the optional call to the language model (see single-take-director-llm.ts).
 */
import { MAX_SCRIPT, scriptEnd, type TakeInputs } from "./single-take";

export type DirectorInputs = Pick<TakeInputs, "mode" | "scene" | "offscreen" | "script" | "voices" | "images" | "videos" | "seconds" | "language">;

/** `fix`: the change the page can make in one click. */
export interface DirectorNote {
  id: string;
  /** "fix": a known cause of failed takes. "advice": makes a take more likely to be right the first time. */
  level: "fix" | "advice";
  text: string;
  fix?: { label: string; patch: Partial<TakeInputs> };
}

/** One spoken line, with who says it according to the words written just before it. */
export interface ScriptLine {
  /** "0-3s", or "" before the first timed moment. */
  moment: string;
  speaker: string | null;
  /** The name just before the line is the object of a verb ("looks at THÉO"): the speaker is unclear. */
  unclear: boolean;
  text: string;
  /** Index, in the script, just after the closing quotation mark. */
  end: number;
}

const QUOTE = /"([^"]+)"|«([^»]+)»|“([^”]+)”/g;
const TIMED = /^\s*(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*s?\s*:/;
/** "WHO SPEAKS:", "FRAMING:": closing blocks, not moments. */
const HEADER = /^\s*\p{Lu}[\p{Lu} ]{2,}:/u;
const NOT_NAMES = new Set(["SCENE", "FRAMING", "WHO", "SPEAKS", "AUDIO", "CAMERA", "VOICES", "REFERENCES", "THE", "AND", "NOT", "NEVER", "ONE", "TWO", "NO"]);
const OBJECT_BEFORE = /\b(at|to|toward|towards|on|from|with|of|for|about)\s*$/i;

export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (name: string, flags = "giu") => new RegExp(`(?<![\\p{L}\\p{N}])${escape(name)}(?![\\p{L}\\p{N}])`, flags);
const short = (s: string, n = 40) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The people of the take: the voices first, then the names written in capitals in the scene and the person off camera. */
export function characters(i: Pick<DirectorInputs, "voices" | "scene" | "offscreen">): string[] {
  const out: string[] = [];
  const add = (name: string) => { if (name && !out.some((n) => fold(n) === fold(name))) out.push(name); };
  i.voices.forEach((v) => add(v.name.trim()));
  for (const text of [i.scene, i.offscreen]) {
    for (const m of text.matchAll(/(?<!\p{L})\p{Lu}[\p{Lu}'’-]{2,}(?!\p{L})/gu)) if (!NOT_NAMES.has(fold(m[0]).toUpperCase())) add(m[0]);
  }
  return out;
}

/** The person who is only heard: the first character named in the "person off camera" field. */
export function offCamera(i: Pick<DirectorInputs, "voices" | "scene" | "offscreen">): string | null {
  if (!i.offscreen.trim()) return null;
  let best: { name: string; at: number } | null = null;
  for (const name of characters(i)) {
    const m = wordRe(fold(name), "iu").exec(fold(i.offscreen));
    if (m && (!best || m.index < best.at)) best = { name, at: m.index };
  }
  return best?.name ?? null;
}

/** The person on screen: the first other character. */
export function onCamera(i: Pick<DirectorInputs, "voices" | "scene" | "offscreen">): string | null {
  const off = offCamera(i);
  return characters(i).find((n) => !off || fold(n) !== fold(off)) ?? null;
}

interface Block { moment: string; start: number; text: string }

function blocks(script: string): Block[] {
  const out: Block[] = [];
  let at = 0;
  for (const line of script.split("\n")) {
    const timed = TIMED.exec(line);
    if (timed || HEADER.test(line) || out.length === 0) out.push({ moment: timed ? `${timed[1]}-${timed[2]}s` : "", start: at, text: "" });
    const b = out[out.length - 1];
    b.text += (b.text ? "\n" : "") + line;
    at += line.length + 1;
  }
  return out;
}

/** Every spoken line, in order, with the character named last before it in its moment. */
export function scriptLines(script: string, names: string[]): ScriptLine[] {
  const lines: ScriptLine[] = [];
  for (const b of blocks(script)) {
    let from = 0;
    for (const m of b.text.matchAll(QUOTE)) {
      const before = b.text.slice(from, m.index).replace(TIMED, "");
      let speaker: string | null = null, at = -1, unclear = false;
      for (const name of names) {
        for (const hit of fold(before).matchAll(wordRe(fold(name)))) {
          if (hit.index > at) { at = hit.index; speaker = name; unclear = OBJECT_BEFORE.test(before.slice(0, hit.index)); }
        }
      }
      lines.push({ moment: b.moment, speaker, unclear, text: (m[1] ?? m[2] ?? m[3]).trim(), end: b.start + m.index + m[0].length });
      from = m.index + m[0].length;
    }
  }
  return lines;
}

/** The sentences of a moment, words in quotation marks left out. */
const sentences = (text: string) => text.replace(QUOTE, " … ").split(/(?<=[.!?])\s+/);
/** "lips stay closed and still", "mouth closed": said anywhere in the moment. */
const LIPS_KEPT = /\b(lips?|mouth)\b[^.]*\b(closed|still|shut)\b/;
const hasQuote = (s: string) => /"[^"]+"|«[^»]+»|“[^”]+”/.test(s);
const MOUTH_MOVES = /\b(lips?|mouth)\b[^.]*\b(part|parts|parting|open|opens|opening|move|moves|moving|tremble|trembles)\b|\b(mouths|mouthing|whispers|murmurs)\b/;
const NEGATED = /\b(not|never|no|without)\b|n['’]t\b|\b(closed|shut|still)\b/;

/** How a block's moments are said in WHO SPEAKS: "at 0-3s", "twice at 38-42s". */
function moments(list: ScriptLine[]): string {
  const counts = new Map<string, number>();
  list.forEach((l) => counts.set(l.moment || "the start", (counts.get(l.moment || "the start") ?? 0) + 1));
  const parts = [...counts].map(([m, c]) => (c === 1 ? `at ${m}` : `${c === 2 ? "twice" : `${c} times`} at ${m}`));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0];
}

/** The closing block that says who speaks, built from the script: no spoken word is repeated in it. */
export function whoSpeaksBlock(i: DirectorInputs): string | null {
  const names = characters(i);
  const lines = scriptLines(i.script, names);
  if (lines.length === 0 || lines.some((l) => !l.speaker || l.unclear)) return null;
  const off = offCamera(i);
  const speakers = names.filter((n) => lines.some((l) => l.speaker === n));
  if (speakers.length < 2) return null;
  const say = speakers.map((n) => {
    const own = lines.filter((l) => l.speaker === n);
    return `${n}${off && fold(off) === fold(n) ? ", off camera," : ""} speaks exactly ${own.length === 1 ? "once" : `${own.length} times`}: ${moments(own)}.`;
  });
  const main = onCamera(i);
  const keep = off && main ? ` ${main}, on screen, keeps the lips closed and still while ${off} speaks.` : " While one speaks, the other keeps the lips closed and still.";
  return `WHO SPEAKS: one voice at a time, never two together, never overlapping. ${say.join(" ")} Each line is spoken once, by its speaker only.${keep}`;
}

/** One timed moment of the script, spoken or silent, for the page's timeline. */
export interface ScriptMoment { from: number; to: number; start: number; end: number; lines: ScriptLine[] }
export function scriptMoments(script: string, names: string[]): ScriptMoment[] {
  const spoken = scriptLines(script, names);
  return blocks(script).flatMap((b) => {
    const m = TIMED.exec(b.text);
    const end = b.start + b.text.length;
    return m ? [{ from: Number(m[1]), to: Number(m[2]), start: b.start, end, lines: spoken.filter((l) => l.end > b.start && l.end <= end) }] : [];
  });
}

/** The spoken lines in order, each with the person who says it. A line nobody clearly says is a person of its own. */
export function spokenBy(script: string, names: string[]): { role: string; name: string | null; text: string; from: number; to: number }[] {
  return scriptMoments(script, names).flatMap((m) => m.lines.map((l) => ({ name: l.speaker, clear: !!l.speaker && !l.unclear, text: l.text, from: m.from, to: m.to })))
    .map(({ clear, ...l }, i) => ({ ...l, role: clear ? fold(l.name!) : `?${i}` }));
}

/** Advice on the take as it is in the form. Empty when the script follows the method. */
export function directorNotes(i: DirectorInputs): DirectorNote[] {
  const notes: DirectorNote[] = [];
  const script = i.script;
  if (!script.trim()) return notes;
  const names = characters(i);
  const lines = scriptLines(script, names);
  const off = offCamera(i);
  const main = onCamera(i);

  // The voices must carry exactly the names of the script.
  i.voices.forEach((v, n) => {
    const name = v.name.trim();
    if (!name || wordRe(name, "gu").test(script)) return;
    const spelled = [...script.matchAll(/(?<!\p{L})\p{L}[\p{L}'’-]*(?!\p{L})/gu)].map((m) => m[0]).filter((w) => fold(w) === fold(name));
    if (spelled.length === 0) return;
    const best = spelled.find((w) => w === w.toUpperCase()) ?? spelled[0];
    notes.push({
      id: `voice-name-${n}`, level: "fix",
      text: `La voix ${n + 1} s'appelle ${name}, mais le script écrit ${best}. Gardez exactement la même écriture, accents et majuscules compris, pour que le modèle relie cette voix à ses répliques.`,
      fix: { label: `Renommer la voix ${best}`, patch: { voices: i.voices.map((x, k) => (k === n ? { ...x, name: best } : x)) } },
    });
  });

  // Who says each line.
  for (const l of lines) {
    const where = l.moment ? ` (${l.moment})` : "";
    if (!l.speaker) {
      notes.push({ id: `speaker-${l.end}`, level: "fix", text: `« ${short(l.text)} »${where} : aucun personnage n'est nommé juste avant cette réplique. Écrivez qui la dit, par exemple « ${main ?? "VINCENT"} says: ».` });
    } else if (l.unclear) {
      notes.push({ id: `speaker-${l.end}`, level: "fix", text: `« ${short(l.text)} »${where} : le dernier nom avant cette réplique est ${l.speaker}, mais comme la personne regardée ou à qui on parle. Écrivez qui la dit juste avant.` });
    }
  }

  // A line in quotation marks twice may be spoken twice.
  const seen = new Map<string, number>();
  lines.forEach((l) => seen.set(fold(l.text), (seen.get(fold(l.text)) ?? 0) + 1));
  for (const [text, count] of seen) {
    if (count > 1) {
      const line = lines.find((l) => fold(l.text) === text)!;
      notes.push({ id: `twice-${text}`, level: "fix", text: `« ${short(line.text)} » est entre guillemets ${count} fois : le modèle peut la dire ${count} fois. Ne gardez les guillemets que là où elle est dite.` });
    }
  }

  if (off && main) {
    const theirs = lines.filter((l) => l.speaker && !l.unclear && fold(l.speaker) === fold(off));
    // While the person off camera speaks, the person on screen keeps the lips closed.
    const bare = theirs.filter((l) => {
      const b = blocks(script).find((x) => x.start <= l.end && l.end <= x.start + x.text.length + 1);
      return !b || !LIPS_KEPT.test(fold(b.text));
    });
    if (bare.length) {
      const sentence = ` While ${off} speaks, ${main}'s lips stay closed and still.`;
      let fixed = script;
      [...bare].sort((a, b) => b.end - a.end).forEach((l) => { fixed = fixed.slice(0, l.end) + sentence + fixed.slice(l.end); });
      notes.push({
        id: "lips-closed", level: "fix",
        text: `${bare.length} réplique${bare.length > 1 ? "s" : ""} de ${off} sur ${theirs.length} ne précise${bare.length > 1 ? "nt" : ""} pas que ${main} garde les lèvres fermées pendant ce temps (${[...new Set(bare.map((l) => l.moment || "début"))].join(", ")}). Sans cela, ${main} peut articuler les mots de ${off}.`,
        fix: { label: "L'ajouter après chacune de ces répliques", patch: { script: fixed.slice(0, MAX_SCRIPT) } },
      });
    }
    // A mouth movement written in a moment where the person off camera speaks.
    for (const b of blocks(script)) {
      if (!theirs.some((l) => b.start <= l.end && l.end <= b.start + b.text.length + 1)) continue;
      for (const s of sentences(b.text)) {
        // toLowerCase keeps the length: the words found can be shown as written.
        const low = s.toLowerCase();
        const m = MOUTH_MOVES.exec(low);
        if (m && !NEGATED.test(low)) {
          const from = Math.max(0, low.lastIndexOf(":", m.index) + 1, low.lastIndexOf(",", m.index) + 1, low.lastIndexOf(" … ", m.index) + 3);
          notes.push({
            id: `mouth-${b.start}`, level: "fix",
            text: `${b.moment || "Au début"} : « ${short(s.slice(from).trim(), 80)} » est écrit au même moment qu'une réplique de ${off}. Le modèle peut faire bouger les lèvres de ${main} sur les mots de ${off} : déplacez-le à un moment où personne ne parle, ou retirez-le.`,
          });
          break;
        }
      }
    }
  }

  // Closing blocks.
  if (!/who speaks/i.test(script) && lines.length > 1) {
    const block = whoSpeaksBlock(i);
    notes.push({
      id: "who-speaks", level: "advice",
      text: "Terminez le script par un bloc WHO SPEAKS : une voix à la fois, combien de fois chaque personnage parle, et quand.",
      ...(block ? { fix: { label: "L'ajouter, écrit d'après le script", patch: { script: `${script.trimEnd()}\n\n${block}`.slice(0, MAX_SCRIPT) } } } : {}),
    });
  }
  if (off && !/framing/i.test(script)) {
    notes.push({
      id: "framing", level: "advice",
      text: `Terminez le script par un bloc FRAMING : ce qui doit rester dans le cadre jusqu'à la dernière seconde (par exemple l'épaule de ${off} au bord du cadre).`,
      fix: { label: "L'ajouter", patch: { script: `${script.trimEnd()}\n\nFRAMING: ${off} stays as the scene describes, at the edge of the frame, for the whole take, until the last second.`.slice(0, MAX_SCRIPT) } },
    });
  }

  // Acting described moment by moment.
  const thin = blocks(script).filter((b) => b.moment && hasQuote(b.text)
    && b.text.replace(QUOTE, " ").replace(TIMED, "").split(/\s+/).filter(Boolean).length < 10);
  if (thin.length) {
    notes.push({ id: "acting", level: "advice", text: `Décrivez le jeu à ${thin.map((b) => b.moment).join(", ")} : regard, tête, paupières, bouche, mâchoire, respiration, silences, intention. Plus c'est précis, meilleur est le jeu.` });
  }

  const end = scriptEnd(script);
  if (end !== null && end < i.seconds - 2) {
    notes.push({ id: "end", level: "advice", text: `Le script s'arrête à ${end} s pour une prise de ${i.seconds} s : dites ce qui se passe jusqu'à la fin, sinon le modèle l'inventera.` });
  }

  if (i.mode === "references") {
    if (i.images.length > 3) notes.push({ id: "images", level: "advice", text: "Trois images nettes et cinématographiques au maximum ont donné le meilleur résultat : une pour le visage, le cadrage et la lumière, une ou deux pour une attitude." });
    i.images.forEach((_, n) => {
      if (n > 0 && !new RegExp(`\\bImage${n + 1}\\b`).test(script)) {
        notes.push({ id: `image-${n}`, level: "advice", text: `Image${n + 1} n'est jamais appelée dans le script : écrivez « as in Image${n + 1} » au moment de cette attitude.` });
      }
    });
    if (i.videos.length) notes.push({ id: "videos", level: "advice", text: "Pour l'instant, les prises sont meilleures sans vidéo de référence : ses secondes sont facturées et le modèle copie son rythme. Préférez des images nettes et cinématographiques." });
  }
  return notes;
}

/* ---------- The director (language model, optional) ---------- */

export interface DirectorRequest {
  take: DirectorInputs;
  /** What the user wants, in any language: "he takes the blow in silence after Maman". */
  wishes: string;
  /** Answers to the questions of the previous round. */
  answers: { question: string; answer: string }[];
}

export interface DirectorReply {
  questions: { question: string; options: string[] }[];
  script: string;
  changes: { what: string; why: string }[];
  /** Spoken lines added or removed by the director: the page shows them. */
  dialogue: { removed: string[]; added: string[] };
  notes: DirectorNote[];
}

export const MAX_WISHES = 2000;

const METHOD = `You are a film director preparing ONE continuous take for the HappyWan video model. You rewrite the script so the model plays it right the first time. Follow this method, which made a perfect take:
1. Write like a director. Timed moments "0-3s:", "3-7s:"... covering the whole take, at the real pace of the lines (about 1.7 spoken words per second, never above 2.5).
2. In each moment, describe the acting precisely: gaze, head, eyelids, corners of the mouth, jaw, breathing, silences, intention. Restrained, naturalistic cinema. Keep every acting idea of the current script unless the user's wishes change it.
3. Name the speaker in CAPITALS just before every spoken line ("VINCENT says:", "THEO answers alone:"), spelled exactly like the character's voice name.
4. After every line of the person off camera, write that the person on screen keeps the lips closed and still. For a key word of the person off camera, write that it belongs only to them and that the person on screen does not say, repeat, whisper or mouth it.
5. Never write a mouth movement (lips parting, mouth opening, a breath through the mouth) during, or just after, a line of the other person. Write silences as "nobody speaks".
6. Put each spoken line in quotation marks ONCE. Never quote spoken words anywhere else.
7. Keep every spoken line word for word, in the same order and with the same speaker, unless the user's wishes or answers ask to change the dialogue.
8. If reference images show attitudes, call them at their moment: "as in Image2".
9. End with a "WHO SPEAKS:" block (one voice at a time, never together; how many times each character speaks and at which moments, without repeating the words) and a "FRAMING:" block (what stays in the frame until the last second).
10. Write the script in English; only the words in quotation marks are in the spoken language.
Ask a question only when the answer changes the script (who says a line, the intention of a moment, when a gesture happens): at most 3 questions, each with 2 to 4 short options. Still return your best script. Write questions, options and changes in the language of the user's wishes; if there are none, in French.
Return ONLY a JSON object, without markdown: {"questions":[{"question":"...","options":["..."]}],"script":"...","changes":[{"what":"...","why":"..."}]}`;

/** The two messages sent to the model. Only text: no address, no file. */
export function directorMessages(r: DirectorRequest): { role: "system" | "user"; content: string }[] {
  const t = r.take;
  const facts = {
    length_seconds: t.seconds,
    spoken_language: t.language,
    scene: t.scene,
    person_off_camera: t.offscreen,
    voices: t.voices.map((v, n) => `Audio${n + 1}: ${v.name}`),
    reference_images: t.mode === "references" ? t.images.map((im, n) => `Image${n + 1}: ${im.note}`) : [],
    current_script: t.script,
    automatic_checks: directorNotes(t).map((n) => n.text),
    user_wishes: r.wishes,
    answers: r.answers,
  };
  return [{ role: "system", content: METHOD }, { role: "user", content: JSON.stringify(facts, null, 2) }];
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/**
 * The model miscounts the lines (it counted moments in a test: "VINCENT speaks 9 times" for 12 lines).
 * Its WHO SPEAKS block is replaced by the one computed from its own script, when the speakers are clear.
 */
export function recountWhoSpeaks(script: string, take: DirectorInputs): string {
  const at = script.search(/^\s*WHO SPEAKS\s*:/im);
  if (at < 0) return script;
  const rest = script.slice(at);
  const next = rest.slice(1).search(/^\s*(?!WHO SPEAKS)\p{Lu}[\p{Lu} ]{2,}:/mu);
  const before = script.slice(0, at).trimEnd(), after = next < 0 ? "" : rest.slice(next + 1).trim();
  const block = whoSpeaksBlock({ ...take, script: before });
  if (!block) return script;
  return [before, block, after].filter(Boolean).join("\n\n").slice(0, MAX_SCRIPT);
}

/** Reads the model's answer. Throws when there is no usable script. */
export function parseDirectorReply(raw: string, take: DirectorInputs): DirectorReply {
  const body = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = body.indexOf("{"), end = body.lastIndexOf("}");
  let data: Record<string, unknown>;
  try { data = JSON.parse(body.slice(start, end + 1)); } catch { throw new Error("La réponse du réalisateur est illisible. Redemandez."); }
  const script = recountWhoSpeaks(str(data.script, MAX_SCRIPT), take);
  if (!script) throw new Error("Le réalisateur n'a pas envoyé de script. Redemandez.");
  const questions = (Array.isArray(data.questions) ? data.questions : []).slice(0, 3).flatMap((q) => {
    const question = str((q as Record<string, unknown>)?.question, 300);
    const options = (Array.isArray((q as Record<string, unknown>)?.options) ? (q as { options: unknown[] }).options : []).map((o) => str(o, 120)).filter(Boolean).slice(0, 4);
    return question ? [{ question, options }] : [];
  });
  const changes = (Array.isArray(data.changes) ? data.changes : []).slice(0, 20).flatMap((c) => {
    const what = str((c as Record<string, unknown>)?.what, 300), why = str((c as Record<string, unknown>)?.why, 300);
    return what ? [{ what, why }] : [];
  });
  const spoken = (s: string) => scriptLines(s, []).map((l) => l.text);
  const before = spoken(take.script), after = spoken(script);
  const missing = (a: string[], b: string[]) => a.filter((x) => !b.some((y) => fold(y) === fold(x)));
  return { questions, script, changes, dialogue: { removed: missing(before, after), added: missing(after, before) }, notes: directorNotes({ ...take, script }) };
}
