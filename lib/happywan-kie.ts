/**
 * HappyWan on Kie.ai (docs.kie.ai, read 2026-12-11). Server only.
 *
 * Differences with fal.ai that matter for money:
 *  - errors come back as HTTP 200 with a `code` in the body: always read it;
 *  - resolution must be uppercase ("480P"): a lowercase value is refused;
 *  - the prompt names references "Image1" / "Audio1", without a space;
 *  - generated files are deleted after 14 days (we copy them to R2 at once).
 */
import { HappyWanSubmitError, compactReferenceNames, isPublicHttps, type HappyWanInput, type HappyWanPoll, type HappyWanTask } from "./happywan-types";

export { isPublicHttps } from "./happywan-types";
export const toKiePrompt = compactReferenceNames;

const API_ORIGIN = "https://api.kie.ai";
const CREATE_URL = `${API_ORIGIN}/api/v1/jobs/createTask`;
const RECORD_PATH = "/api/v1/jobs/recordInfo";
const MODEL = "happywan/video";

/** Codes after which Kie says nothing was queued, so nothing was billed. */
const REFUSED_CODES = new Set([400, 401, 402, 403, 404, 405, 413, 422, 429, 433, 455, 505]);
/** Poll codes worth retrying later: the task itself is not known to have failed. */
const RETRY_POLL_CODES = new Set([401, 403, 408, 429, 455, 500, 502, 503]);

function headers(): Record<string, string> {
  const key = process.env.KIE_API_KEY;
  if (!key) throw new HappyWanSubmitError("KIE_API_KEY is not configured", "no");
  return { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
}

export function isKieTask(statusUrl: string): boolean {
  try {
    const url = new URL(statusUrl);
    return url.origin === API_ORIGIN && url.pathname === RECORD_PATH;
  } catch { return false; }
}

function recordUrl(taskId: string): string {
  const url = new URL(RECORD_PATH, API_ORIGIN);
  url.searchParams.set("taskId", taskId);
  return url.href;
}

export async function submitKie(input: HappyWanInput): Promise<HappyWanTask> {
  const auth = headers();
  let res: Response;
  try {
    res = await fetch(CREATE_URL, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        model: MODEL,
        input: {
          prompt: toKiePrompt(input.prompt),
          reference_image_urls: input.imageUrls,
          reference_audio_urls: input.audioUrls,
          reference_task_type: "auto",
          resolution: "480P",
          aspect_ratio: input.aspectRatio,
          duration: input.seconds,
          audio: true,
          output_format: "mp4",
        },
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new HappyWanSubmitError(`No answer from Kie.ai: ${e instanceof Error ? e.message : String(e)}`, "unknown");
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    const refused = res.status >= 400 && res.status < 500 && res.status !== 408;
    throw new HappyWanSubmitError(`Kie.ai answered HTTP ${res.status}: ${text.slice(0, 300)}`, refused ? "no" : "unknown");
  }
  let body: { code?: unknown; msg?: unknown; data?: { taskId?: unknown } } = {};
  try { body = JSON.parse(text); } catch { /* handled below */ }
  if (typeof body.code === "number" && body.code !== 200) {
    throw new HappyWanSubmitError(
      `Kie.ai refused (code ${body.code}): ${String(body.msg ?? "").slice(0, 300)}`,
      REFUSED_CODES.has(body.code) ? "no" : "unknown",
    );
  }
  const taskId = body.data?.taskId;
  if (body.code !== 200 || typeof taskId !== "string" || !/^[\w-]{1,128}$/.test(taskId)) {
    throw new HappyWanSubmitError("Kie.ai accepted the request but its answer is unreadable", "unknown");
  }
  const url = recordUrl(taskId);
  return { requestId: taskId, statusUrl: url, responseUrl: url };
}

/** Throws on a hiccup: the caller keeps the block as "processing" and asks again later. */
export async function pollKie(statusUrl: string): Promise<HappyWanPoll> {
  if (!isKieTask(statusUrl)) throw new Error("Unexpected provider URL");
  const res = await fetch(statusUrl, { headers: headers(), cache: "no-store", signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Kie.ai HTTP ${res.status}`);
  const body = await res.json().catch(() => null) as
    | { code?: unknown; msg?: unknown; data?: { state?: unknown; resultJson?: unknown; failCode?: unknown; failMsg?: unknown } }
    | null;
  if (!body || typeof body.code !== "number") throw new Error("Kie.ai answer unreadable");
  if (body.code !== 200) {
    if (RETRY_POLL_CODES.has(body.code)) throw new Error(`Kie.ai code ${body.code}`);
    return { status: "failed", error: `Kie.ai code ${body.code}: ${String(body.msg ?? "").slice(0, 200)}` };
  }
  const data = body.data ?? {};
  if (data.state === "fail") {
    return { status: "failed", error: `Kie.ai ${String(data.failCode ?? "")}: ${String(data.failMsg ?? "generation failed")}`.slice(0, 300) };
  }
  if (data.state !== "success") return { status: "processing" };

  let urls: unknown;
  try { urls = (JSON.parse(String(data.resultJson)) as { resultUrls?: unknown }).resultUrls; } catch { /* below */ }
  const videoUrl = Array.isArray(urls) ? urls.find((u) => typeof u === "string") : undefined;
  if (!videoUrl || !isPublicHttps(videoUrl)) return { status: "failed", error: "Kie.ai returned no usable video address" };
  return { status: "ready", videoUrl };
}
