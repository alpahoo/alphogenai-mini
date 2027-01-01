/**
 * The administrator's renders, whatever tool made them, in one shape. Read by the browser too: no server module here.
 */
import { ACCESS_ENGINES } from "./comfy/access-engines";
import { failureText } from "./simplijutsu/config";
import { TAKE_PROVIDERS, type TakeProvider } from "./single-take";

/** "check": the administrator has something to do, such as looking at the provider's dashboard. */
export type RenderState = "running" | "check" | "done" | "failed" | "cancelled";
export interface RenderItem {
  id: string;
  source: "comfy" | "take" | "podcast" | "job";
  tool: string;
  title: string;
  detail: string;
  state: RenderState;
  /** Null: nobody knows. */
  percent: number | null;
  /** True when `percent` only follows the usual duration. */
  estimated: boolean;
  created_at: string;
  /** Last change: a render that ended after the last visit is still to be looked at. */
  updated_at: string;
  href: string;
}

/**
 * Usual seconds of a creation of « Image et vidéo », from the runs of November and December 2026, machine start included:
 * 5 s of video in 92 s in Turbo, 113 s in full quality, 136 s at 704p; an image in about 100 s.
 */
export function usualStudioSeconds(kind: "video" | "image", p: Record<string, unknown>): number {
  if (kind === "image") return 100;
  return 20 + (p.resolution === "704p" ? 116 : p.quality === "full" ? 95 : 75) * (Number(p.seconds ?? 5) / 5);
}

const short = (text: unknown, max = 120) => {
  const line = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
export const usd = (cents: number) => (cents / 100).toLocaleString("fr-FR", { style: "currency", currency: "USD" });

/* ---------- Usual durations of a single take ---------- */

/**
 * Usual seconds until a take is ready, from the takes of December 2026: 15 s in about 5 min 30, 45 s in about
 * 10 min 30 at 480p and 32 min at 720p.
 */
export const usualTakeSeconds = (seconds: number, resolution: string) =>
  Math.max(240, resolution === "720p" ? 54 * seconds - 480 : 210 + 9.3 * seconds);

/** Never the end: only the provider can say that it is ready. */
export function estimatedPercent(elapsedMs: number, usualSeconds: number): number {
  const done = Math.max(0, elapsedMs) / 1000 / usualSeconds;
  return Math.round(done <= 1 ? done * 90 : Math.min(98, 90 + (done - 1) * 8));
}

/* ---------- One reader per table ---------- */

export interface ComfyRow {
  id: string; status: string; error_code: string | null; runtime: string; created_at: string; finished_at: string | null;
  progress: { part?: number; parts?: number; percent?: number } | null; params_effective: Record<string, unknown> | null;
}
const MODES: Record<string, string> = { people: "Personne", things: "Objet", restyle: "Style", motion: "Mouvement" };

export function fromComfy(r: ComfyRow, now = Date.now()): RenderItem {
  const engine = Object.values(ACCESS_ENGINES).find((e) => e.runtime === r.runtime);
  const p = r.params_effective ?? {};
  const state: RenderState = r.status === "queued" || r.status === "running" ? "running"
    : r.status === "done" || r.status === "cancelled" ? r.status : "failed";
  const parts = Math.max(1, r.progress?.parts ?? 1);
  const percent = state === "running" && r.progress
    ? Math.min(100, Math.round(((Math.max(1, r.progress.part ?? 1) - 1) * 100 + (r.progress.percent ?? 0)) / parts)) : null;
  // « Image et vidéo » does not report its progress: the usual duration stands in, and says so.
  const studio = engine?.page.startsWith("/admin/studio?") ?? false;
  const guess = studio && state === "running" ? estimatedPercent(now - Date.parse(r.created_at), usualStudioSeconds(engine === ACCESS_ENGINES["moss-image"] ? "image" : "video", p)) : null;
  const facts = [MODES[String(p.mode)], typeof p.seconds === "number" ? `${p.seconds.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s` : "", typeof p.size === "string" ? p.size : ""].filter(Boolean).join(" · ");
  return {
    id: r.id, source: "comfy", tool: engine?.label ?? r.runtime, title: short(p.prompt) || "Sans description",
    detail: state === "failed" ? failureText(r.error_code) : r.status === "queued" ? "En attente d'une machine" : facts,
    state, percent: percent ?? guess, estimated: percent === null && guess !== null, created_at: r.created_at, updated_at: r.finished_at ?? r.created_at,
    href: r.runtime === ACCESS_ENGINES.simplijutsu.runtime ? `${engine!.page}?historique` : !engine ? "/admin/studio" : studio ? `${engine.page}&run=${r.id}` : engine.page,
  };
}

export interface TakeRow {
  id: string; status: string; seconds: number; resolution: string; cents: number; billed_cents: number | null;
  error_message: string | null; created_at: string; updated_at: string; inputs: { scene?: string; mode?: string; provider?: TakeProvider } | null;
}
export function fromTake(r: TakeRow, now = Date.now()): RenderItem {
  const running = r.status === "submitting" || r.status === "processing";
  const facts = `${r.inputs?.mode === "extend" ? "+" : ""}${r.seconds} s · ${r.resolution} · ${TAKE_PROVIDERS[r.inputs?.provider ?? "muapi"]} · ${usd(r.billed_cents ?? r.cents)}`;
  return {
    id: r.id, source: "take", tool: "Plan unique", title: short(r.inputs?.scene) || "Sans description",
    detail: r.status === "uncertain" ? "À vérifier : cette prise a peut-être été facturée." : r.status === "failed" ? short(r.error_message, 200) || "La prise n'a pas été faite." : facts,
    state: running ? "running" : r.status === "uncertain" ? "check" : r.status === "ready" ? "done" : "failed",
    percent: running ? estimatedPercent(now - Date.parse(r.created_at), usualTakeSeconds(r.seconds, r.resolution)) : null, estimated: true,
    created_at: r.created_at, updated_at: r.updated_at, href: `/admin/single-take?prise=${r.id}`,
  };
}

export interface PodcastRow {
  id: string; status: string; reserved_cents: number; error_message: string | null; created_at: string; updated_at: string;
  podcasts: { title: string | null } | null; podcast_multishot_blocks: { status: string }[] | null;
}
export function fromPodcast(r: PodcastRow): RenderItem {
  const blocks = r.podcast_multishot_blocks ?? [];
  const ready = blocks.filter((b) => b.status === "ready").length;
  const working = r.status === "assembling" || (r.status === "active" && blocks.some((b) => b.status === "submitting" || b.status === "processing"));
  const state: RenderState = working ? "running" : r.status === "active" ? "check" : r.status === "done" || r.status === "cancelled" ? r.status : "failed";
  return {
    id: r.id, source: "podcast", tool: "Podcast multi-plans", title: short(r.podcasts?.title) || "Podcast",
    detail: state === "failed" ? short(r.error_message, 200) || "Le montage a échoué." : r.status === "assembling" ? "Montage final"
      : `${ready} bloc${ready > 1 ? "s" : ""} prêt${ready > 1 ? "s" : ""} sur ${blocks.length} · ${usd(r.reserved_cents)}`,
    state, percent: working && r.status === "active" && blocks.length ? Math.round((ready / blocks.length) * 100) : null, estimated: false,
    created_at: r.created_at, updated_at: r.updated_at, href: `/admin/podcast-multishot?lancement=${r.id}`,
  };
}

export interface JobRow { id: string; status: string; prompt: string | null; engine_used: string | null; error_message: string | null; created_at: string; updated_at: string }
export function fromJob(r: JobRow): RenderItem {
  const state: RenderState = r.status === "done" || r.status === "cancelled" ? r.status : r.status === "failed" ? "failed" : "running";
  return {
    id: r.id, source: "job", tool: "Espace client", title: short(r.prompt) || "Sans description",
    detail: state === "failed" ? short(r.error_message, 200) || "Le rendu a échoué." : r.engine_used ?? "",
    state, percent: null, estimated: false, created_at: r.created_at, updated_at: r.updated_at, href: "/admin/jobs",
  };
}

/* ---------- The drawer's three lists ---------- */

/** What this browser has already looked at: everything that ended before `since`, and these renders. */
export interface Seen { since: string; ids: string[] }

export function groupRenders(items: RenderItem[], seen: Seen) {
  const waiting = (r: RenderItem) => r.state === "check"
    || ((r.state === "done" || r.state === "failed") && Date.parse(r.updated_at) > Date.parse(seen.since) && !seen.ids.includes(r.id));
  return {
    running: items.filter((r) => r.state === "running"),
    waiting: items.filter(waiting),
    finished: items.filter((r) => r.state !== "running" && !waiting(r)),
  };
}
