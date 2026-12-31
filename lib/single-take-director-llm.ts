/**
 * The director (language model) of the single-take page: network only, the rules are in single-take-director.ts.
 *
 * It goes through the Research LiteLLM gateway, like the rest of the app. Off unless
 * SINGLE_TAKE_DIRECTOR_ENABLED=true. The model is SINGLE_TAKE_DIRECTOR_MODEL, else gemini-2.5-flash.
 * Only the text of the form is sent: never a file or an address.
 */
import { LANGUAGES, MAX_IMAGES, MAX_NOTE, MAX_OFFSCREEN, MAX_SCENE, MAX_SCRIPT, MAX_VIDEOS, MAX_VOICES, TAKE_MODES, TAKE_SECONDS } from "./single-take";
import { MAX_WISHES, directorMessages, parseDirectorReply, type DirectorInputs, type DirectorReply, type DirectorRequest } from "./single-take-director";

export const directorEnabled = () => process.env.SINGLE_TAKE_DIRECTOR_ENABLED === "true";
const TIMEOUT_MS = 90_000;
const MAX_TOKENS = 6000;
/** Best of the free models of the gateway in a test on 2026-12-21 (lines kept, "Maman" left to Théo, 5 s). */
const DEFAULT_MODEL = "gemini-2.5-flash";

export class DirectorError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const list = (v: unknown, max: number) => (Array.isArray(v) ? v.slice(0, max) : []).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");

/** What the page sends. Lenient: the director helps on an unfinished form. */
export function parseDirectorRequest(body: Record<string, unknown>): DirectorRequest {
  const t = (body.take && typeof body.take === "object" ? body.take : {}) as Record<string, unknown>;
  const take: DirectorInputs = {
    mode: TAKE_MODES.includes(t.mode as never) ? (t.mode as DirectorInputs["mode"]) : "references",
    scene: text(t.scene, MAX_SCENE),
    offscreen: text(t.offscreen, MAX_OFFSCREEN),
    script: text(t.script, MAX_SCRIPT),
    voices: list(t.voices, MAX_VOICES).map((v) => ({ url: "", name: text(v.name, 40), seconds: 0 })),
    images: list(t.images, MAX_IMAGES).map((im) => ({ url: "", note: text(im.note, MAX_NOTE) })),
    videos: list(t.videos, MAX_VIDEOS).map((v) => ({ url: "", note: text(v.note, MAX_NOTE), seconds: 0 })),
    seconds: TAKE_SECONDS.includes(t.seconds as never) ? (t.seconds as number) : 15,
    language: Object.hasOwn(LANGUAGES, String(t.language)) ? (t.language as DirectorInputs["language"]) : "fr",
  };
  const wishes = text(body.wishes, MAX_WISHES).trim();
  if (!take.script.trim() && !wishes) throw new DirectorError(400, "Écrivez un premier script, ou dites au réalisateur ce que vous voulez.");
  const answers = list(body.answers, 3).map((a) => ({ question: text(a.question, 300), answer: text(a.answer, 300) })).filter((a) => a.answer.trim());
  return { take, wishes, answers };
}

/** `tokens`: what the gateway says it used, to know the real cost. */
export async function askDirector(request: DirectorRequest): Promise<DirectorReply & { model: string; tokens: number | null }> {
  const url = process.env.RESEARCH_LLM_GATEWAY_URL, token = process.env.RESEARCH_LLM_SERVICE_TOKEN;
  if (!url || !token) throw new DirectorError(503, "Le réalisateur n'est pas configuré (RESEARCH_LLM_GATEWAY_URL).");
  const model = process.env.SINGLE_TAKE_DIRECTOR_MODEL || DEFAULT_MODEL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${url.replace(/\/+$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ model, max_tokens: MAX_TOKENS, temperature: 0.4, messages: directorMessages(request) }),
      signal: controller.signal,
    });
    if (!res.ok) throw new DirectorError(502, res.status === 429 ? "Le réalisateur est occupé : redemandez dans une minute." : `Le réalisateur n'a pas répondu (${res.status}).`);
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[]; usage?: { total_tokens?: number }; model?: string };
    const content = data.choices?.[0]?.message?.content ?? "";
    try {
      return { ...parseDirectorReply(content, request.take), model: data.model ?? model, tokens: data.usage?.total_tokens ?? null };
    } catch (e) { throw new DirectorError(502, (e as Error).message); }
  } catch (e) {
    if (e instanceof DirectorError) throw e;
    throw new DirectorError(504, controller.signal.aborted ? "Le réalisateur a mis trop de temps. Redemandez." : "Le réalisateur est injoignable.");
  } finally { clearTimeout(timer); }
}
