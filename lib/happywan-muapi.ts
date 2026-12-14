/**
 * HappyWan on MuAPI (api.muapi.ai OpenAPI spec, read 2026-12-11). Server only.
 *
 *  - submit: POST /api/v1/happywan-reference-to-video, header `x-api-key`;
 *    fields images_list (≤10), audios_list (≤5), resolution "480p" (default 720p!);
 *  - the prompt names references "Image1" / "Audio1", without a space;
 *  - poll: GET /api/v1/predictions/{id}/result, status queued | pending |
 *    processing | completed | failed | cancelled, video in `outputs[0]`;
 *  - costs are debited on completion, failed tasks are refunded;
 *  - a TEST key ("is_test", GET /api/v1/key/info) returns the same mock image
 *    for every request, at no cost: seen in production on 2026-12-13. Such a
 *    key is refused before sending, and an image is never accepted as a block.
 */
import { HappyWanSubmitError, compactReferenceNames, isPublicHttps, type HappyWanInput, type HappyWanPoll, type HappyWanTask } from "./happywan-types";

const API_ORIGIN = "https://api.muapi.ai";
const SUBMIT_URL = `${API_ORIGIN}/api/v1/happywan-reference-to-video`;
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

export async function submitMuapi(input: HappyWanInput): Promise<HappyWanTask> {
  const auth = headers();
  if ((await muapiKeyIsTest()) === true) {
    throw new HappyWanSubmitError(
      "MUAPI_API_KEY is a MuAPI TEST key: it returns a fake image instead of a video. Put the real (production) key in Vercel and redeploy.",
      "no",
    );
  }
  let res: Response;
  try {
    res = await fetch(SUBMIT_URL, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        prompt: compactReferenceNames(input.prompt),
        images_list: input.imageUrls,
        audios_list: input.audioUrls,
        resolution: "480p",
        aspect_ratio: input.aspectRatio,
        duration: input.seconds,
        audio: true,
      }),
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
  return { status: "ready", videoUrl };
}
