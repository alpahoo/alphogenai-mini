/**
 * HappyWan on Metaso (https://metaso.cn/minimax-h3/api-docs/llms.txt, read 2026-12-20). Server only.
 *
 *  - submit: POST /api/minimax/v2/video_generation, `Authorization: Bearer`, model "happywan".
 *    Same model as MuAPI, about half the price. It cannot continue a video ("extend");
 *  - the `Idempotency-Key` is the take's id: the same key gives the same task back, never a second bill;
 *  - price: POST /api/minimax/v2/credits/estimate, free, no key needed;
 *  - reference videos are billed like the new seconds in that estimate, 45 s together at most;
 *  - poll: GET /api/minimax/v2/query/video_generation/{id}, kept 7 days; the bill is at {id}/usage;
 *  - billed in prepaid credits: the dollars shown here are only their value.
 */
import { HappyWanSubmitError, compactReferenceNames, isPublicHttps, toCents, type HappyWanInput, type HappyWanPoll, type HappyWanTask, type SingleTakeInput } from "./happywan-types";

const ORIGIN = "https://metaso.cn";
const SUBMIT_PATH = "/api/minimax/v2/video_generation";
const TASK_PATH = /^\/api\/minimax\/v2\/query\/video_generation\/[\w-]{1,128}$/;
/** First pack bought on 2026-12-15: 1574 credits for 10.80 yuan. 6.70 yuan for a dollar on 2026-12-18. */
const USD_PER_CREDIT = 10.8 / 1574 / 6.7;
export const METASO_MAX_VIDEO_SECONDS = 45;

/**
 * What Metaso really debits, compared with its own estimate: exactly 7/6 on the 7 finished takes of
 * 2026-12-20 and 21 (720p, 15 and 45 s; not explained by its public documentation).
 */
const BILLED_PER_ESTIMATED = 7 / 6;

export const metasoCreditsToCents = (credits: number) => toCents(credits * USD_PER_CREDIT);

function headers(): Record<string, string> {
  const key = process.env.METASO_API_KEY;
  if (!key) throw new HappyWanSubmitError("METASO_API_KEY is not configured", "no");
  return { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

export function isMetasoTask(statusUrl: string): boolean {
  try {
    const url = new URL(statusUrl);
    return url.origin === ORIGIN && TASK_PATH.test(url.pathname) && !url.search;
  } catch { return false; }
}

function requestBody(input: SingleTakeInput): Record<string, unknown> {
  if (input.mode === "extend") throw new HappyWanSubmitError("Metaso cannot continue a video", "no");
  const media = (kind: "image" | "video" | "audio", urls: string[], role = `reference_${kind}`) =>
    urls.map((url) => ({ type: `${kind}_url`, [`${kind}_url`]: { url }, role }));
  return {
    model: "happywan",
    content: [
      { type: "text", text: input.prompt },
      ...(input.mode === "image"
        ? media("image", [input.imageUrl], "first_frame")
        : [...media("image", input.imageUrls), ...media("video", input.videoUrls), ...media("audio", input.audioUrls)]),
    ],
    resolution: input.resolution,
    duration: input.seconds,
    ratio: input.mode === "image" ? "adaptive" : input.aspectRatio,
    model_parameters: { generate_audio: true },
  };
}

/** Metaso's own price for this exact take. Free call. Throws when the price cannot be read. */
export async function quoteMetasoSingleTake(input: SingleTakeInput): Promise<{ cents: number; credits: number }> {
  const res = await fetch(`${ORIGIN}/api/minimax/v2/credits/estimate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "happywan", taskType: "GENERATION", resolution: input.resolution, outputVideoSeconds: input.seconds,
      // A "45-second" clip often lasts 45.06 s, and the estimate refuses 46.
      inputVideoSeconds: input.mode === "references" ? Math.min(METASO_MAX_VIDEO_SECONDS, Math.ceil(input.videoSeconds)) : 0,
      inputImageCount: input.mode === "references" ? input.imageUrls.length : 1,
    }),
    cache: "no-store", signal: AbortSignal.timeout(10_000),
  });
  const body = await res.json().catch(() => null) as { errCode?: unknown; data?: { totalCreditCost?: unknown } } | null;
  const credits = body?.data?.totalCreditCost;
  if (!res.ok || body?.errCode !== 0 || typeof credits !== "number" || !Number.isFinite(credits) || credits <= 0) {
    throw new Error(`Metaso price unreadable (HTTP ${res.status})`);
  }
  return { credits, cents: metasoCreditsToCents(credits) };
}

/**
 * Podcast blocks (480p, images and voices, no video): the price of one second as Metaso bills it, not as it
 * estimates it. Its price follows the seconds exactly. Free call. Throws when the price cannot be read.
 */
export async function metasoSecondPrice(): Promise<{ credits: number; cents: number }> {
  const seconds = METASO_MAX_VIDEO_SECONDS;
  const quote = await quoteMetasoSingleTake({ mode: "references", prompt: "", resolution: "480p", seconds, imageUrls: ["", "", ""], videoUrls: [], videoSeconds: 0, audioUrls: [], aspectRatio: "16:9" });
  const credits = quote.credits * BILLED_PER_ESTIMATED / seconds;
  return { credits, cents: credits * USD_PER_CREDIT * 100 };
}

/** Metaso's documentation names references in Chinese: give both names where each one is introduced. */
export function metasoReferenceNames(prompt: string): string {
  const seen = new Set<string>();
  return compactReferenceNames(prompt).replace(/\b(Image|Audio)(\d+)\b/g, (name, kind: "Image" | "Audio", n: string) => {
    if (seen.has(name)) return name;
    seen.add(name);
    return `${name} (${kind === "Image" ? "图" : "音频"}${n})`;
  });
}

/** One podcast block. `blockKey` names this attempt: the same key never pays twice. */
export const submitMetasoBlock = (input: HappyWanInput, blockKey: string): Promise<HappyWanTask> =>
  submitMetasoSingleTake({ ...input, mode: "references", prompt: metasoReferenceNames(input.prompt), resolution: "480p", videoUrls: [], videoSeconds: 0 }, blockKey);

/** Credits left, or null when it could not be read. Free call. */
export async function metasoBalance(): Promise<number | null> {
  try {
    const res = await fetch(`${ORIGIN}/api/minimax/v2/credits/balance`, { headers: headers(), cache: "no-store", signal: AbortSignal.timeout(8_000) });
    const body = await res.json().catch(() => null) as { balance?: unknown } | null;
    return res.ok && typeof body?.balance === "number" ? body.balance : null;
  } catch { return null; }
}

/** One continuous shot. Costs real credits. `takeId` makes a repeated request harmless. */
export async function submitMetasoSingleTake(input: SingleTakeInput, takeId: string): Promise<HappyWanTask> {
  const request = { method: "POST", headers: { ...headers(), "Idempotency-Key": takeId }, body: JSON.stringify(requestBody(input)) };
  let problem = "";
  // Metaso fetches the files before it answers. Without a clear answer, ask once more with the same key.
  for (const timeout of [55_000, 25_000]) {
    let res: Response;
    try {
      res = await fetch(`${ORIGIN}${SUBMIT_PATH}`, { ...request, signal: AbortSignal.timeout(timeout) });
    } catch (e) {
      problem = `No answer from Metaso: ${e instanceof Error ? e.message : String(e)}`;
      continue;
    }
    const text = await res.text().catch(() => "");
    if (res.ok) {
      const id = taskId(text);
      if (id) {
        const url = `${ORIGIN}/api/minimax/v2/query/video_generation/${id}`;
        return { requestId: id, statusUrl: url, responseUrl: url };
      }
      problem = "Metaso accepted the request but its answer is unreadable";
      continue;
    }
    // 4xx = refused before anything ran, unless an earlier try may have gone through.
    const refused = !problem && res.status < 500 && res.status !== 408;
    const message = `Metaso answered ${res.status}: ${text.slice(0, 300)}`;
    if (refused) throw new HappyWanSubmitError(message, "no");
    problem = problem || message;
  }
  throw new HappyWanSubmitError(problem, "unknown");
}

function taskId(text: string): string | null {
  try {
    const id = (JSON.parse(text) as { task_id?: unknown } | null)?.task_id;
    const value = typeof id === "number" && Number.isSafeInteger(id) ? String(id) : id;
    return typeof value === "string" && /^[\w-]{1,128}$/.test(value) ? value : null;
  } catch { return null; }
}

/** Throws on a hiccup: the caller keeps the take as "processing" and asks again later. */
export async function pollMetaso(statusUrl: string): Promise<HappyWanPoll> {
  if (!isMetasoTask(statusUrl)) throw new Error("Unexpected provider URL");
  const get = (url: string) => fetch(url, { headers: headers(), cache: "no-store", signal: AbortSignal.timeout(15_000) });
  const res = await get(statusUrl);
  // Even a 404 proves nothing: tasks disappear after 7 days, billed or not.
  if (!res.ok) throw new Error(`Metaso HTTP ${res.status}`);
  const task = (await res.json().catch(() => null) as { task?: Record<string, unknown> } | null)?.task;
  if (!task || typeof task.status !== "string") throw new Error("Metaso answer unreadable");

  if (task.status === "failed" || task.status === "cancelled") {
    const reason = (task.error as { message?: unknown } | null | undefined)?.message;
    return { status: "failed", error: `Metaso ${task.status}${typeof reason === "string" ? `: ${reason}` : ""}`.slice(0, 300) };
  }
  if (task.status !== "succeeded") return { status: "processing" };

  const videoUrl = (task.content as { url?: unknown } | null | undefined)?.url;
  if (typeof videoUrl !== "string" || !isPublicHttps(videoUrl)) return { status: "failed", error: "Metaso returned no usable video address" };
  // The bill is only information: never lose a finished video for it.
  const bill = await get(`${statusUrl}/usage`).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { total_credits?: unknown } | null;
  const credits = bill?.total_credits;
  return { status: "ready", videoUrl, ...(typeof credits === "number" && credits >= 0 ? { billedCents: metasoCreditsToCents(credits) } : {}) };
}
