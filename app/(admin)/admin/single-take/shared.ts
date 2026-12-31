import { sentVideoSeconds, type TakeInputs } from "@/lib/single-take";

/** `inputs` is exactly what was priced: the same is sent when paying. */
export type Quote = { id: string; inputs: TakeInputs; cents: number; credits?: number; max_cents: number; within_cap: boolean; prompt: string; warnings: string[] };
export type Take = {
  id: string; status: "submitting" | "processing" | "ready" | "failed" | "uncertain"; seconds: number; resolution: string; cents: number; billed_cents: number | null;
  video_url: string | null; error: string | null; can_check: boolean; created_at: string; inputs: TakeInputs;
};
export const isOpen = (t: Take) => t.status === "submitting" || t.status === "processing";
/** MuAPI sometimes bills less than its own rule when a video is sent. */
export const quoteIsMaximum = (q: Quote) => q.inputs.provider === "muapi" && sentVideoSeconds(q.inputs) > 0;

/** What is still missing before a price can be asked, in the order of the page. Null when nothing is. */
export function missingInput(form: TakeInputs): string | null {
  const refs = [...form.images, ...form.videos];
  if (form.mode === "image" && !form.image_url.trim()) return "Ajoutez l'image de départ.";
  if (form.mode === "extend" && !form.video_url.trim()) return "Ajoutez la vidéo à continuer.";
  if (form.mode === "references") {
    if (refs.length === 0) return "Ajoutez au moins une image ou une vidéo de référence.";
    if (refs.some((r) => !r.url.trim())) return "Une référence n'a pas d'adresse.";
    if (refs.some((r) => !r.note.trim())) return "Dites ce qu'il faut prendre dans chaque référence.";
    if (form.voices.some((v) => !v.name.trim())) return "Donnez un nom de personnage à chaque voix.";
    if (form.voices.length > 0 && !form.voices_agreed) return "Confirmez l'accord pour les voix.";
  }
  if (!form.scene.trim()) return "Décrivez qui et où.";
  if (!form.script.trim()) return "Écrivez le script.";
  return null;
}

const API = "/api/admin/single-take";
export async function call<T>(body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(API, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Erreur ${res.status}`);
  return json as T;
}

/** How long a video lasts, read by the browser: the providers bill the seconds of the videos they are sent. */
function videoLength(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    const fail = () => done(() => reject(new Error("La durée d'une vidéo est illisible. Vérifiez son adresse, ou utilisez un fichier MP4 (H.264).")));
    const timer = setTimeout(fail, 20_000);
    const done = (end: () => void) => { clearTimeout(timer); video.onloadedmetadata = null; video.onerror = null; video.removeAttribute("src"); end(); };
    video.preload = "metadata";
    video.onloadedmetadata = () => { const s = video.duration; if (Number.isFinite(s) && s > 0) done(() => resolve(s)); else fail(); };
    video.onerror = fail;
    video.src = url.trim();
  });
}

export async function withVideoLengths(form: TakeInputs): Promise<TakeInputs> {
  if (form.mode === "extend") return { ...form, video_seconds: await videoLength(form.video_url) };
  if (form.mode !== "references") return form;
  return { ...form, videos: await Promise.all(form.videos.map(async (v) => ({ ...v, seconds: await videoLength(v.url) }))) };
}

/** The server refuses bigger requests before our code can answer. */
const MAX_UPLOAD_BYTES = 4_400_000;

/** Sends one file and returns its public address. */
export async function send(file: File): Promise<string> {
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("Ce fichier dépasse 4 Mo : réduisez-le, ou collez son adresse https://.");
  const data = new FormData();
  data.append("file", file);
  const res = await fetch("/api/upload", { method: "POST", body: data });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.url) throw new Error(json.error || "L'envoi du fichier a échoué.");
  return json.url;
}
