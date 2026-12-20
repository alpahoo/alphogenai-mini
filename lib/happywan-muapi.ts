/**
 * HappyWan on MuAPI (api.muapi.ai OpenAPI spec, read 2026-12-11). Server only.
 *
 *  - submit: POST /api/v1/happywan-reference-to-video, header `x-api-key`;
 *    fields images_list (≤10), audios_list (≤5), resolution "480p" (default 720p!);
 *  - single take (2 to 45 s, native audio), same task format and same polling:
 *    happywan-image-to-video animates one exact first frame, without references;
 *    happywan-reference-to-video follows images, videos and voices, without a first frame;
 *    happywan-extend continues an existing video, with a prompt only;
 *  - price: POST /api/v1/models/{name}/estimate-cost with the same body, free.
 *    It forgets the seconds of the videos sent, which the model pages say are billed too, and the
 *    balance must cover them: 45 s + a 45 s video in 720p was refused with $8.59 left (2026-12-20);
 *  - the prompt names references "Image1" / "Audio1", without a space;
 *  - poll: GET /api/v1/predictions/{id}/result, status queued | pending |
 *    processing | completed | failed | cancelled, video in `outputs[0]`;
 *  - costs are debited on completion, failed tasks are refunded;
 *  - a TEST key ("is_test", GET /api/v1/key/info) returns the same mock image
 *    for every request, at no cost: seen in production on 2026-12-13. Such a
 *    key is refused before sending, and an image is never accepted as a block.
 */
import { HappyWanSubmitError, compactReferenceNames, isPublicHttps, toCents, type HappyWanInput, type HappyWanPoll, type HappyWanTask, type SingleTakeInput } from "./happywan-types";

const API_ORIGIN = "https://api.muapi.ai";
const REFERENCE_MODEL = "happywan-reference-to-video";
const RESULT_PATH = /^\/api\/v1\/predictions\/[\w-]{1,128}\/result$/;

function headers(): Record<string, string> {
  const key = process.env.MUAPI_API_KEY;
  if (!key) throw new HappyWanSubmitError("MUAPI_API_KEY is not configured", "no");
  return { "x-api-key": key, "Content-Type": "application/json" };
}

/** Extensions MuAPI uses for images. A video block must never be one of these. */
const IMAGE_EXTENSION = /\.(avif|png|jpe?g|webp|gif|bmp|heic|svg)$/i;

export function looksLikeImage(url: string): boolean {
  try { return IMAGE_EXTENSION.test(new URL(url).pathname); } catch { return false; }
}

/**
 * true = test key (mock outputs), false = real key, null = could not tell.
 * Free call. Cached for the life of the server instance, per key.
 */
const keyKindCache = new Map<string, boolean>();
export async function muapiKeyIsTest(): Promise<boolean | null> {
  const key = process.env.MUAPI_API_KEY;
  if (!key) return null;
  if (keyKindCache.has(key)) return keyKindCache.get(key)!;
  try {
    const res = await fetch(`${API_ORIGIN}/api/v1/key/info`, {
      headers: { "x-api-key": key }, cache: "no-store", signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const body = await res.json().catch(() => null) as { is_test?: unknown } | null;
    if (typeof body?.is_test !== "boolean") return null;
    keyKindCache.set(key, body.is_test);
    return body.is_test;
  } catch { return null; }
}

/** Test hook. */
export function resetMuapiKeyCache() { keyKindCache.clear(); }

export function isMuapiTask(statusUrl: string): boolean {
  try {
    const url = new URL(statusUrl);
    return url.origin === API_ORIGIN && RESULT_PATH.test(url.pathname) && !url.search;
  } catch { return false; }
}

export function submitMuapi(input: HappyWanInput): Promise<HappyWanTask> {
  return sendTask(REFERENCE_MODEL, {
    prompt: compactReferenceNames(input.prompt),
    images_list: input.imageUrls,
    audios_list: input.audioUrls,
    resolution: "480p",
    aspect_ratio: input.aspectRatio,
    duration: input.seconds,
    audio: true,
  });
}

function singleTakeRequest(input: SingleTakeInput): { model: string; payload: Record<string, unknown> } {
  const common = { prompt: input.prompt, duration: input.seconds, resolution: input.resolution, audio: true };
  switch (input.mode) {
    // The video keeps the shape of the image ("adaptive").
    case "image": return { model: "happywan-image-to-video", payload: { ...common, image_url: input.imageUrl, aspect_ratio: "adaptive" } };
    case "references": return { model: REFERENCE_MODEL, payload: {
      ...common, images_list: input.imageUrls, videos_list: input.videoUrls, audios_list: input.audioUrls, aspect_ratio: input.aspectRatio,
    } };
    case "extend": return { model: "happywan-extend", payload: { ...common, video_url: input.videoUrl } };
  }
}

/** One continuous shot. Costs real money. */
export function submitMuapiSingleTake(input: SingleTakeInput): Promise<HappyWanTask> {
  const { model, payload } = singleTakeRequest(input);
  return sendTask(model, payload);
}

/** The provider's price for this exact take, in cents, rounded up: the most it can cost when videos are sent. Free call. Throws when the price cannot be read. */
export async function quoteMuapiSingleTake(input: SingleTakeInput): Promise<number> {
  const { model, payload } = singleTakeRequest(input);
  const res = await fetch(`${API_ORIGIN}/api/v1/models/${model}/estimate-cost`, {
    method: "POST", headers: headers(), body: JSON.stringify(payload),
    cache: "no-store", signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`MuAPI price HTTP ${res.status}`);
  const body = await res.json().catch(() => null) as { cost?: unknown } | null;
  const cost = body?.cost;
  if (typeof cost !== "number" || !Number.isFinite(cost) || cost <= 0) throw new Error("MuAPI price unreadable");
  const sent = input.mode === "image" ? 0 : Math.ceil(input.videoSeconds);
  return toCents(cost * (input.seconds + sent) / input.seconds);
}

/** Dollars left, or null when it could not be read (or when bonuses make it unclear). Free call. */
export async function muapiBalance(): Promise<number | null> {
  try {
    const res = await fetch(`${API_ORIGIN}/api/v1/account/balance`, { headers: headers(), cache: "no-store", signal: AbortSignal.timeout(8_000) });
    const body = await res.json().catch(() => null) as { balance?: unknown; bonus_balances?: unknown } | null;
    if (!res.ok || typeof body?.balance !== "number" || Object.keys(body.bonus_balances ?? {}).length > 0) return null;
    return body.balance;
  } catch { return null; }
}

async function sendTask(model: string, payload: Record<string, unknown>): Promise<HappyWanTask> {
  const auth = headers();
  if ((await muapiKeyIsTest()) === true) {
    throw new HappyWanSubmitError(
      "MUAPI_API_KEY is a MuAPI TEST key: it returns a fake image instead of a video. Put the real (production) key in Vercel and redeploy.",
      "no",
    );
  }
  let res: Response;
  try {
    res = await fetch(`${API_ORIGIN}/api/v1/${model}`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new HappyWanSubmitError(`No answer from MuAPI: ${e instanceof Error ? e.message : String(e)}`, "unknown");
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    // 4xx = refused before anything ran (validation, balance, key, rate limit). 408/5xx = unclear.
    const refused = res.status >= 400 && res.status < 500 && res.status !== 408;
    throw new HappyWanSubmitError(`MuAPI answered ${res.status}: ${text.slice(0, 300)}`, refused ? "no" : "unknown");
  }
  let body: { request_id?: unknown; status?: unknown } = {};
  try { body = JSON.parse(text); } catch { /* handled below */ }
  const id = body.request_id;
  if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id)) {
    throw new HappyWanSubmitError("MuAPI accepted the request but its answer is unreadable", "unknown");
  }
  if (body.status === "failed") throw new HappyWanSubmitError(`MuAPI refused: ${text.slice(0, 300)}`, "no");
  const url = `${API_ORIGIN}/api/v1/predictions/${id}/result`;
  return { requestId: id, statusUrl: url, responseUrl: url };
}

/** Throws on a hiccup: the caller keeps the block as "processing" and asks again later. */
export async function pollMuapi(statusUrl: string): Promise<HappyWanPoll> {
  if (!isMuapiTask(statusUrl)) throw new Error("Unexpected provider URL");
  const res = await fetch(statusUrl, { headers: headers(), cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (res.status >= 500 || res.status === 429 || res.status === 401 || res.status === 403 || res.status === 408) {
    throw new Error(`MuAPI HTTP ${res.status}`);
  }
  const body = await res.json().catch(() => null) as Record<string, unknown> | null;
  if (res.status >= 400) return { status: "failed", error: `MuAPI HTTP ${res.status}: ${JSON.stringify(body ?? {}).slice(0, 200)}` };
  if (!body || typeof body.status !== "string") throw new Error("MuAPI answer unreadable");

  if (body.status === "failed" || body.status === "cancelled") {
    const reason = body.error ?? body.message ?? body.detail ?? body.status;
    return { status: "failed", error: `MuAPI ${body.status}: ${typeof reason === "string" ? reason : JSON.stringify(reason)}`.slice(0, 300) };
  }
  if (body.status !== "completed") return { status: "processing" };

  const outputs = Array.isArray(body.outputs) ? body.outputs : [];
  const videoUrl = outputs.find((u): u is string => typeof u === "string");
  if (!videoUrl || !isPublicHttps(videoUrl)) return { status: "failed", error: "MuAPI returned no usable video address" };
  if (looksLikeImage(videoUrl)) {
    return { status: "failed", error: "MuAPI returned an image, not a video (a test key does this). Nothing usable to keep." };
  }
  const billed = (body.cost as { amount_usd?: unknown } | null | undefined)?.amount_usd;
  return { status: "ready", videoUrl, ...(typeof billed === "number" && billed >= 0 ? { billedCents: toCents(billed) } : {}) };
}
