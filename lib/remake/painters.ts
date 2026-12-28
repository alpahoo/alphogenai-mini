/**
 * Picture editors that repaint a key frame. Server only. One request = one picture, never sent twice.
 *
 *  - Metaso (https://metaso.cn/minimax-h3/api-docs/llms.txt, read and tried 2026-12-28): MiniMax-H3-Image, 3 images at
 *    most, 20 free pictures per account, then HTTP 402. The `Idempotency-Key` is our picture's id;
 *  - our own Modal GPU is not here: it reads and writes the private storage directly (`store.ts`);
 *  - MuAPI (https://api.muapi.ai/openapi.json, read 2026-12-28): gpt-image-2-image-to-image, billed per picture.
 */
import { muapiKeyIsTest } from "@/lib/happywan-muapi";
import { isPublicHttps } from "@/lib/happywan-types";
import type { Provider } from "./config";

type RemoteProvider = Exclude<Provider, "modal">;

const METASO = "https://metaso.cn/api/minimax/v2";
const MUAPI = "https://api.muapi.ai/api/v1";
const TASK_ID = /^[\w-]{1,128}$/;
export const MAX_PICTURE_BYTES = 40 * 1024 * 1024;

/** `sent`: "no" = refused before anything ran; "unknown" = it may have been counted or billed. */
export class PaintError extends Error {
  constructor(message: string, readonly sent: "no" | "unknown") { super(message); }
}
export type PaintInput = { id: string; prompt: string; width: number; height: number; images: { png: Buffer; url: string }[] };
export type PaintState = { status: "processing" } | { status: "ready"; url: string } | { status: "failed"; error: string };

function headers(provider: RemoteProvider): Record<string, string> {
  const key = provider === "metaso" ? process.env.METASO_API_KEY : process.env.MUAPI_API_KEY;
  if (!key) throw new PaintError(`La clé ${provider === "metaso" ? "METASO_API_KEY" : "MUAPI_API_KEY"} manque dans Vercel.`, "no");
  return { "Content-Type": "application/json", ...(provider === "metaso" ? { Authorization: `Bearer ${key}` } : { "x-api-key": key }) };
}

export async function submitPainting(provider: RemoteProvider, input: PaintInput): Promise<string> {
  const auth = headers(provider);
  if (provider === "muapi" && (await muapiKeyIsTest()) === true) throw new PaintError("MUAPI_API_KEY est une clé de test : elle renvoie une fausse image. Rien n'a été envoyé.", "no");
  const request = provider === "metaso"
    ? { url: `${METASO}/image_generation`, headers: { ...auth, "Idempotency-Key": input.id }, body: {
        model: "MiniMax-H3-Image", prompt: input.prompt, size: `${input.width}x${input.height}`, output_format: "png", enhance_prompt: false,
        images: input.images.map(image => ({ image_url: `data:image/png;base64,${image.png.toString("base64")}` })) } }
    : { url: `${MUAPI}/gpt-image-2-image-to-image`, headers: auth, body: {
        prompt: input.prompt, images_list: input.images.map(image => image.url), aspect_ratio: "auto", resolution: "2K", quality: "high" } };
  let response: Response, text: string;
  try {
    response = await fetch(request.url, { method: "POST", headers: request.headers, body: JSON.stringify(request.body), signal: AbortSignal.timeout(90_000), redirect: "error" });
    text = await response.text();
  } catch { throw new PaintError("Pas de réponse claire du fournisseur : l'image a peut-être été comptée. Vérifie chez lui avant de recommencer.", "unknown"); }
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* handled below */ }
  if (response.status === 402) throw new PaintError(provider === "metaso"
    ? "Les 20 images gratuites de Metaso sont épuisées : choisis MuAPI." : "Le solde MuAPI est insuffisant.", "no");
  if (response.status >= 400 && response.status < 500 && response.status !== 408) {
    const detail = (body?.error as { message?: unknown } | undefined)?.message ?? body?.detail;
    throw new PaintError(`Refusé par le fournisseur (${response.status})${typeof detail === "string" ? ` : ${detail.slice(0, 200)}` : ""}.`, "no");
  }
  const id = provider === "metaso" ? body?.task_id : body?.request_id;
  const value = typeof id === "number" && Number.isSafeInteger(id) ? String(id) : id;
  if (!response.ok || typeof value !== "string" || !TASK_ID.test(value)) throw new PaintError("Réponse illisible du fournisseur : l'image a peut-être été comptée. Vérifie chez lui avant de recommencer.", "unknown");
  return value;
}

/** Throws on a hiccup: the caller keeps the picture as "processing" and asks again later. */
export async function pollPainting(provider: RemoteProvider, taskId: string): Promise<PaintState> {
  if (!TASK_ID.test(taskId)) throw new Error("Unexpected task id");
  const url = provider === "metaso" ? `${METASO}/query/image_generation/${taskId}` : `${MUAPI}/predictions/${taskId}/result`;
  const response = await fetch(url, { headers: headers(provider), cache: "no-store", signal: AbortSignal.timeout(20_000), redirect: "error" });
  if (!response.ok) throw new Error(`${provider} HTTP ${response.status}`);
  const body = await response.json() as Record<string, unknown>;
  const task = (provider === "metaso" ? body.task : body) as Record<string, unknown> | null | undefined;
  const status = typeof task?.status === "string" ? task.status.toLowerCase() : "";
  if (!task || !status) throw new Error(`${provider} answer unreadable`);
  if (status === "failed" || status === "cancelled") {
    const reason = provider === "metaso" ? task.error_message : task.error;
    return { status: "failed", error: `Le fournisseur n'a pas pu créer l'image${typeof reason === "string" && reason ? ` : ${reason.slice(0, 200)}` : ""}.` };
  }
  if (status !== "succeeded" && status !== "completed") return { status: "processing" };
  const link = provider === "metaso" ? (task.content as { url?: unknown } | undefined)?.url : Array.isArray(task.outputs) ? task.outputs[0] : undefined;
  if (typeof link !== "string" || !isPublicHttps(link)) return { status: "failed", error: "Le fournisseur n'a renvoyé aucune image utilisable." };
  return { status: "ready", url: link };
}

export async function downloadPainting(url: string): Promise<Buffer> {
  if (!isPublicHttps(url)) throw new Error("Unexpected picture address");
  const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(60_000) });
  if (!response.ok || Number(response.headers.get("content-length") ?? 0) > MAX_PICTURE_BYTES) throw new Error(`Picture HTTP ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  if (!data.length || data.length > MAX_PICTURE_BYTES) throw new Error("Picture size");
  return data;
}
