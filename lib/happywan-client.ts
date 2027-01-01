/**
 * HappyWan reference-to-video. Four providers sell the same model. The podcast page offers Metaso
 * (lib/happywan-metaso.ts, the default there since 2027-01-01) and the one the server is set to:
 *  - MuAPI (lib/happywan-muapi.ts), unless HAPPYWAN_PROVIDER says otherwise;
 *  - fal.ai (plain REST queue, below), with HAPPYWAN_PROVIDER=fal;
 *  - Kie.ai (lib/happywan-kie.ts), with HAPPYWAN_PROVIDER=kie.
 * Server only: every submit costs real money. Callers own the spending rules.
 * A task remembers its provider through its status URL, so switching the
 * setting never strands a block that is already running.
 */
import { HappyWanSubmitError, type HappyWanInput, type HappyWanPoll, type HappyWanTask } from "./happywan-types";
import { isKieTask, pollKie, submitKie } from "./happywan-kie";
import { isMetasoTask, pollMetaso, submitMetasoBlock } from "./happywan-metaso";
import { isMuapiTask, pollMuapi, submitMuapi } from "./happywan-muapi";

export { HappyWanSubmitError, type HappyWanInput, type HappyWanPoll, type HappyWanTask } from "./happywan-types";

export type HappyWanProvider = "fal" | "kie" | "muapi" | "metaso";
/** The provider set on the server, offered next to Metaso. */
export function happyWanProvider(): Exclude<HappyWanProvider, "metaso"> {
  const chosen = process.env.HAPPYWAN_PROVIDER;
  return chosen === "kie" || chosen === "fal" ? chosen : "muapi";
}

/** `key` names this attempt: Metaso gives the same task back for the same key. */
export function submitHappyWan(input: HappyWanInput, provider: HappyWanProvider = happyWanProvider(), key: string = crypto.randomUUID()): Promise<HappyWanTask> {
  if (provider === "metaso") return submitMetasoBlock(input, key);
  if (provider === "kie") return submitKie(input);
  if (provider === "muapi") return submitMuapi(input);
  return submitFal(input);
}

export function pollHappyWan(task: { statusUrl: string; responseUrl: string }): Promise<HappyWanPoll> {
  if (isKieTask(task.statusUrl)) return pollKie(task.statusUrl);
  if (isMetasoTask(task.statusUrl)) return pollMetaso(task.statusUrl);
  if (isMuapiTask(task.statusUrl)) return pollMuapi(task.statusUrl);
  return pollFal(task);
}

// ── fal.ai ──────────────────────────────────────────────────────────────────

const MODEL = "alibaba/happy-wan/reference-to-video";
const QUEUE_ORIGIN = "https://queue.fal.run";

function headers(): Record<string, string> {
  const key = process.env.FAL_KEY;
  if (!key) throw new HappyWanSubmitError("FAL_KEY is not configured", "no");
  return { Authorization: `Key ${key}`, "Content-Type": "application/json" };
}

/** The key is attached to these URLs, so they must stay on the provider's own host. */
function queueUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.origin === QUEUE_ORIGIN && url.pathname.startsWith("/alibaba/happy-wan") ? url.href : null;
  } catch { return null; }
}

async function submitFal(input: HappyWanInput): Promise<HappyWanTask> {
  const auth = headers();
  let res: Response;
  try {
    res = await fetch(`${QUEUE_ORIGIN}/${MODEL}`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        prompt: input.prompt,
        reference_image_urls: input.imageUrls,
        reference_audio_urls: input.audioUrls,
        resolution: "480p",
        aspect_ratio: input.aspectRatio,
        duration: input.seconds,
        audio: true,
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new HappyWanSubmitError(`No answer from the provider: ${e instanceof Error ? e.message : String(e)}`, "unknown");
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    const refused = res.status >= 400 && res.status < 500 && res.status !== 408;
    throw new HappyWanSubmitError(`Provider answered ${res.status}: ${text.slice(0, 300)}`, refused ? "no" : "unknown");
  }
  let body: Record<string, unknown> = {};
  try { body = JSON.parse(text); } catch { /* handled below */ }
  const statusUrl = queueUrl(body.status_url);
  const responseUrl = queueUrl(body.response_url);
  if (typeof body.request_id !== "string" || !statusUrl || !responseUrl) {
    throw new HappyWanSubmitError("Provider accepted the request but its answer is unreadable", "unknown");
  }
  return { requestId: body.request_id, statusUrl, responseUrl };
}

/** Throws on a network or server hiccup: the caller keeps the block as "processing". */
async function pollFal(task: { statusUrl: string; responseUrl: string }): Promise<HappyWanPoll> {
  const statusUrl = queueUrl(task.statusUrl);
  const responseUrl = queueUrl(task.responseUrl);
  if (!statusUrl || !responseUrl) throw new Error("Unexpected provider URL");

  const status = await getJson(statusUrl);
  if (status.http >= 500 || status.http === 429 || status.http === 401 || status.http === 403) throw new Error(`Provider status ${status.http}`);
  if (status.http >= 400) return { status: "failed", error: `Provider status ${status.http}` };
  if (status.body.status !== "COMPLETED") return { status: "processing" };

  const result = await getJson(responseUrl);
  if (result.http >= 500 || result.http === 429 || result.http === 401 || result.http === 403) throw new Error(`Provider result ${result.http}`);
  const url = (result.body.video as { url?: unknown } | undefined)?.url;
  if (result.http >= 400 || typeof url !== "string") {
    return { status: "failed", error: JSON.stringify(result.body.detail ?? result.body).slice(0, 300) };
  }
  const host = new URL(url);
  if (host.protocol !== "https:" || !(host.hostname === "fal.media" || host.hostname.endsWith(".fal.media"))) {
    return { status: "failed", error: "Unexpected video host" };
  }
  return { status: "ready", videoUrl: url };
}

async function getJson(url: string): Promise<{ http: number; body: Record<string, unknown> }> {
  const res = await fetch(url, { headers: headers(), cache: "no-store", signal: AbortSignal.timeout(15_000) });
  const body = await res.json().catch(() => ({}));
  return { http: res.status, body: body && typeof body === "object" ? body : {} };
}
