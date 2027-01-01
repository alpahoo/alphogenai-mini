import type { Spoken } from "@/components/tool-frame/heard";

export type Provider = "metaso" | "muapi" | "fal" | "kie";
export const PROVIDERS: Record<Provider, string> = { metaso: "Metaso", muapi: "MuAPI", fal: "fal.ai", kie: "Kie.ai" };

export type PodcastItem = { id: string; title: string | null; language: string; aspect_ratio: string; created_at?: string };
export type RunItem = { id: string; podcast_id: string; status: RunStatus; reserved_cents?: number; final_url?: string | null; created_at?: string };
export type Line = { id?: string; role: string; shot: string; text: string; from: number; to: number };
export type Names = { host_name?: string | null; guest_name?: string | null };
export type Quote = Names & {
  provider: Provider; credits?: number; total_seconds: number; total_cents: number; max_cents: number; within_cap: boolean; warnings?: string[];
  blocks: { index: number; seconds: number; cents: number; prompt: string; lines: Line[] }[];
};
export type Block = {
  index: number; seconds: number; cents: number; status: "planned" | "submitting" | "processing" | "ready" | "failed" | "uncertain"; updated_at: string;
  video_url: string | null; error: string | null; lines?: Line[] | null; editable?: boolean; text_changed?: boolean;
};
type RunStatus = "active" | "assembling" | "done" | "failed" | "cancelled";
export type Snapshot = Names & {
  run: { id: string; podcast_id: string; status: RunStatus; provider: Provider; reserved_cents: number; max_cents: number; final_url: string | null; error: string | null; /** A voice was corrected after this final video. */ final_outdated?: boolean };
  blocks: Block[];
};
export type Form = {
  podcast_id: string; wide_url: string; host_url: string; guest_url: string; host_name: string; guest_name: string; host_look: string; guest_look: string; block_seconds: number; provider: Provider;
};

export const RUN_STATUS: Record<RunStatus, string> = { active: "Ouvert", assembling: "Montage en cours", done: "Terminé", failed: "Montage raté", cancelled: "Fermé" };
export const BLOCK_STATUS: Record<Block["status"], string> = { planned: "À faire", submitting: "Envoi", processing: "En cours", ready: "Prêt", failed: "Pas fait", uncertain: "À vérifier" };
export const SHOTS: Record<string, string> = { wide: "plan large", host: "gros plan", guest: "gros plan" };
export const IMAGES = [
  ["wide_url", "Plan large : les deux, face à la caméra"],
  ["host_url", "Gros plan de la personne de gauche"],
  ["guest_url", "Gros plan de la personne de droite"],
] as const;

export const isWorking = (b: Block) => b.status === "processing" || b.status === "submitting";
export const nameOf = (role: string, names: Names) => (role === "host" ? names.host_name : names.guest_name) || (role === "host" ? "Animateur" : "Invité");
export const dateOf = (iso?: string) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
};

/** Blocks still to be paid, in the server's order: those whose text changed after their video come first. */
export const toPay = (blocks: Block[]) => [...blocks.filter((b) => b.text_changed), ...blocks.filter((b) => b.status === "planned")];

/** The lines of one block, or of several put end to end. */
export function spokenLines(blocks: { seconds: number; lines?: Line[] | null }[], names: Names): Spoken[] {
  let start = 0;
  return blocks.flatMap((b) => {
    const at = start;
    start += b.seconds;
    return (b.lines ?? []).map((l): Spoken => ({ text: l.text, from: at + l.from, to: at + l.to, title: nameOf(l.role, names), tone: l.role === "host" ? "on" : "off" }));
  });
}

/** What is missing before a price can be asked. */
export function missingInput(form: Form): string | null {
  if (!form.podcast_id) return "Choisissez un podcast.";
  const image = IMAGES.find(([key]) => !form[key].trim());
  return image ? `Ajoutez l'image « ${image[1]} ».` : null;
}

const API = "/api/admin/podcast-multishot";
export const soundOf = (runId: string, what: number | "final") => `${API}?run_id=${runId}&sound=${what}`;
export async function call<T>(body?: Record<string, unknown>, query = ""): Promise<T> {
  const res = await fetch(API + query, body
    ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
    : { cache: "no-store" });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Erreur ${res.status}`);
  return json as T;
}
