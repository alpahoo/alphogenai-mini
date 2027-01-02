/**
 * Pictures of the Amazon and headshot packs. Server only.
 *
 * Order: Kie.ai, then LaoZhang, then MuAPI (until its credits run out). Only providers with a key are used.
 * Kie and LaoZhang sell the same model (gemini-nano-banana-3), so the backup looks like the first choice.
 *
 * Money rule: we move on to the next provider only when the previous one surely started nothing. A timeout or an
 * unreadable answer may hide a billed picture, so it fails and the person decides to try again.
 *
 * The task id says who owns it: "kie:<id>", "laozhang:<our picture url>", or a bare MuAPI id (packs made before 2027).
 */
import { randomUUID } from "crypto";
import { isPublicHttps } from "./happywan-types";

const MUAPI_BASE = "https://api.muapi.ai/api/v1";
const KIE_BASE = "https://api.kie.ai/api/v1/jobs";
const LAOZHANG_URL = "https://api.laozhang.ai/v1beta/models/gemini-nano-banana-3:generateContent";
/** Kie answers HTTP 200 with a `code`: after these ones nothing was queued, so nothing was billed. */
const KIE_REFUSED_CODES = new Set([400, 401, 402, 403, 404, 405, 413, 422, 429, 433, 455, 505]);
const MAX_SOURCE_BYTES = 15 * 1024 * 1024;

export type PackImageProvider = "kie" | "laozhang" | "muapi";
export type MuapiEnvironment = "sandbox" | "production";
type Env = Record<string, string | undefined>;
type StartInput = { prompt: string; images: string[]; failedTaskId?: string | null };

/** `safe` = the provider surely started nothing: another one may be tried without paying twice. */
class StartError extends Error {
  constructor(message: string, readonly safe: boolean) { super(message); }
}

export function resolveMuapiConfig(env: Env = process.env): {
  environment: MuapiEnvironment;
  apiKey: string;
} {
  const environment: MuapiEnvironment = env.MUAPI_ENV?.trim().toLowerCase() === "production"
    ? "production"
    : "sandbox";

  if (environment === "production") {
    return {
      environment,
      apiKey: env.MUAPI_PRODUCTION_API_KEY?.trim() || "",
    };
  }

  return {
    environment,
    apiKey: env.MUAPI_SANDBOX_API_KEY?.trim()
      || env.MUAPI_API_KEY?.trim()
      || env.MU_API_KEY?.trim()
      || "",
  };
}

function keyOf(provider: PackImageProvider, env: Env = process.env): string {
  if (provider === "kie") return env.KIE_API_KEY?.trim() || "";
  if (provider === "laozhang") return env.LAOZHANG_API_KEY?.trim() || "";
  return resolveMuapiConfig(env).apiKey;
}

export function packImageProviders(env: Env = process.env): PackImageProvider[] {
  return (["kie", "laozhang", "muapi"] as const).filter(provider => keyOf(provider, env));
}

export function providerOfTask(taskId: string): PackImageProvider {
  return taskId.startsWith("kie:") ? "kie" : taskId.startsWith("laozhang:") ? "laozhang" : "muapi";
}

export function isCommerceImageProviderConfigured() {
  return packImageProviders().length > 0;
}

/** One POST, never sent twice. A 4xx answer means "refused"; silence or a 5xx means "maybe billed". */
async function post(name: string, url: string, headers: Record<string, string>, body: unknown, timeout: number) {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (error) {
    throw new StartError(`${name} gave no answer: ${error instanceof Error ? error.message : String(error)}`, false);
  }
  if (!response.ok) {
    const refused = response.status >= 400 && response.status < 500 && response.status !== 408;
    throw new StartError(`${name} request failed (${response.status}).`, refused);
  }
  try {
    return await response.json() as Record<string, unknown>;
  } catch {
    throw new StartError(`${name} answer is unreadable.`, false);
  }
}

async function startKie(input: StartInput): Promise<string> {
  const body = await post("Kie.ai", `${KIE_BASE}/createTask`, { Authorization: `Bearer ${keyOf("kie")}` }, {
    model: "nano-banana-3",
    input: { prompt: input.prompt, image_input: input.images, aspect_ratio: "1:1", resolution: "1K" },
  }, 30_000) as { code?: unknown; msg?: unknown; data?: { taskId?: unknown } };
  if (typeof body.code === "number" && body.code !== 200) {
    throw new StartError(`Kie.ai refused (code ${body.code}): ${String(body.msg ?? "").slice(0, 200)}`, KIE_REFUSED_CODES.has(body.code));
  }
  const taskId = body.data?.taskId;
  if (typeof taskId !== "string" || !/^[\w-]{1,128}$/.test(taskId)) throw new StartError("Kie.ai returned no task id.", false);
  return `kie:${taskId}`;
}

/** LaoZhang takes the pictures in the request and answers with the finished one: we store it, then return its address. */
async function startLaozhang(input: StartInput): Promise<string> {
  let photos: { inlineData: { mimeType: string; data: string } }[];
  try {
    photos = await Promise.all(input.images.map(async (url) => {
      if (!isPublicHttps(url)) throw new Error("source photo address");
      const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15_000) });
      const mimeType = (response.headers.get("content-type")?.split(";")[0].trim() ?? "").replace("image/jpg", "image/jpeg");
      if (!response.ok || !/^image\/(jpeg|png|webp)$/.test(mimeType)) throw new Error("source photo format");
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > MAX_SOURCE_BYTES) throw new Error("source photo size");
      return { inlineData: { mimeType, data: bytes.toString("base64") } };
    }));
  } catch (error) {
    throw new StartError(`LaoZhang: ${error instanceof Error ? error.message : String(error)}`, true);
  }
  const body = await post("LaoZhang", LAOZHANG_URL, { Authorization: `Bearer ${keyOf("laozhang")}` }, {
    contents: [{ role: "user", parts: [{ text: input.prompt }, ...photos] }],
    generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "1:1", imageSize: "1K" } },
  }, 55_000) as { candidates?: { content?: { parts?: { thought?: boolean; inlineData?: { data?: string } }[] } }[] };
  const picture = (body.candidates?.[0]?.content?.parts ?? []).filter(part => part.inlineData?.data && !part.thought).at(-1);
  // HTTP 200 without a picture (moderation, mostly) is billed: never pay a third provider for the same refusal.
  if (!picture?.inlineData?.data) throw new StartError("LaoZhang returned no picture.", false);
  const { uploadBufferToR2 } = await import("./r2");
  const sharp = (await import("sharp")).default;
  const jpeg = await sharp(Buffer.from(picture.inlineData.data, "base64")).jpeg({ quality: 95 }).toBuffer();
  return `laozhang:${await uploadBufferToR2(jpeg, `packs/laozhang/${randomUUID()}.jpg`, "image/jpeg")}`;
}

async function startMuapi(input: StartInput): Promise<string> {
  const data = await post("MuAPI", `${MUAPI_BASE}/nano-banana-2-edit`, { "x-api-key": keyOf("muapi") }, {
    prompt: input.prompt,
    images_list: input.images,
    aspect_ratio: "1:1",
    google_search: false,
    resolution: "1k",
    output_format: "jpg",
  }, 30_000);
  if (typeof data.request_id !== "string" || !data.request_id) throw new StartError("MuAPI returned no task id.", false);
  return data.request_id;
}

const STARTERS: Record<PackImageProvider, (input: StartInput) => Promise<string>> = {
  kie: startKie, laozhang: startLaozhang, muapi: startMuapi,
};

/** `failedTaskId`: the task of this same picture that just failed. Its provider goes last, so "try again" changes hands. */
export async function startCommerceImage(input: StartInput): Promise<string> {
  const failed = input.failedTaskId ? providerOfTask(input.failedTaskId) : null;
  const providers = packImageProviders().sort((a, b) => Number(a === failed) - Number(b === failed));
  if (!providers.length) throw new Error("Commerce image generation is not configured.");
  const errors: string[] = [];
  for (const provider of providers) {
    try {
      return await STARTERS[provider](input);
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
      if (!(error instanceof StartError) || !error.safe) break;
    }
  }
  throw new Error(errors.join(" | "));
}

type Poll = { status: "processing" } | { status: "ready"; url: string } | { status: "failed"; error: string };

async function pollKie(taskId: string): Promise<Poll> {
  const response = await fetch(`${KIE_BASE}/recordInfo?taskId=${encodeURIComponent(taskId)}`, {
    headers: { Authorization: `Bearer ${keyOf("kie")}` }, cache: "no-store", signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { status: "processing" };
  const body = await response.json() as { code?: number; data?: { state?: string; resultJson?: string } };
  if (body.code === 404 || body.code === 422) return { status: "failed", error: "Image generation failed." };
  if (body.code !== 200) return { status: "processing" };
  if (body.data?.state === "fail") return { status: "failed", error: "Image generation failed." };
  if (body.data?.state !== "success") return { status: "processing" };
  let urls: unknown;
  try { urls = (JSON.parse(String(body.data.resultJson)) as { resultUrls?: unknown }).resultUrls; } catch { /* handled below */ }
  const url = Array.isArray(urls) ? urls.find((item): item is string => typeof item === "string" && isPublicHttps(item)) : undefined;
  return url ? { status: "ready", url } : { status: "failed", error: "Image generation returned no picture." };
}

async function pollMuapi(taskId: string): Promise<Poll> {
  const response = await fetch(`${MUAPI_BASE}/predictions/${encodeURIComponent(taskId)}/result`, {
    headers: { "Content-Type": "application/json", "x-api-key": keyOf("muapi") },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return { status: "processing" };
  const data = await response.json() as Record<string, unknown>;
  const status = String(data.status ?? data.state ?? "").toLowerCase();
  if (status === "failed") return { status: "failed", error: "Image generation failed." };
  if (status !== "completed" && status !== "succeeded") return { status: "processing" };
  const outputs = Array.isArray(data.outputs) ? data.outputs : [];
  const nested = data.output && typeof data.output === "object" ? data.output as Record<string, unknown> : null;
  const nestedUrls = nested?.urls && typeof nested.urls === "object" ? nested.urls as Record<string, unknown> : null;
  const url = typeof outputs[0] === "string" ? outputs[0]
    : typeof data.output === "string" ? data.output
    : typeof nestedUrls?.get === "string" ? nestedUrls.get : null;
  return url ? { status: "ready", url } : { status: "processing" };
}

export async function pollCommerceImage(taskId: string): Promise<Poll> {
  const provider = providerOfTask(taskId);
  if (provider === "laozhang") return { status: "ready", url: taskId.slice("laozhang:".length) };
  if (!keyOf(provider)) throw new Error("Commerce image generation is not configured.");
  return provider === "kie" ? pollKie(taskId.slice("kie:".length)) : pollMuapi(taskId);
}
