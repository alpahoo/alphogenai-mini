import type { createServiceClient } from "@/lib/supabase/service";
import { characters, spokenBy } from "./single-take-director";
import type { TakeInputs } from "./single-take";
import type { Choice, Fix, FixStatus, Take, VoiceRef } from "./voice-fix";

/** Server side of the voice corrections, shared by the page's route and the computer's route. */
export type Service = ReturnType<typeof createServiceClient>;
export const FIXES = "voice_fixes";
export const BUCKET = "voice-fixes";
const BLOCKS = "podcast_multishot_blocks";
const RUNS = "podcast_multishot_runs";
const SINGLE_TAKES = "single_takes";

export type StoredTake = Take & { path: string };
export type StoredChoice = Choice & { /** The video the take is laid on. */ base: string; /** The video it will replace. */ expected: string };
export interface FixRow {
  id: string; user_id: string; /** Of a podcast block, or of a single take: never both. */ run_id: string | null; block_id: string | null; take_id: string | null;
  block_attempt: number; line: number;
  request: { text: string; from: number; to: number; ref: VoiceRef; takes: number; seed: number; language?: string; video_url: string };
  status: FixStatus; takes: StoredTake[]; choice: StoredChoice | null; result_url: string | null; original_url: string;
  progress: number; claim_id: string | null; claims: number; error_message: string | null; created_at: string; updated_at: string;
}

/** The computer's key. Without it, the tool is closed on both sides. */
export const workerSecret = () => process.env.VOICE_STUDIO_WORKER_SECRET?.trim() || null;

export class FixError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** A finished video whose lines can be said again. */
export interface Subject {
  kind: "block" | "take"; id: string; userId: string; attempt: number; seconds: number; video_url: string; language: string;
  lines: { role: string; text: string }[];
  /** What a correction of this video is filed under. */
  owner: { run_id: string; block_id: string } | { take_id: string };
  /** Why its video may not change now. */
  busy: string | null;
  /** Why its lines cannot be trusted. */
  unusable: string | null;
  /** Where its corrected video is kept, without the end of the name. */
  file: string;
}

interface BlockRow { id: string; run_id: string; block_index: number; seconds: number; status: string; attempt: number; video_url: string | null }
interface RunRow { id: string; user_id: string; podcast_id?: string; status: string; inputs: { plan?: { index: number; text_changed?: boolean; lines: { role: string; text: string }[] }[] } | null }

async function one<T>(service: Service, table: string, columns: string, filters: Record<string, string | number>): Promise<T | null> {
  let q = service.from(table).select(columns);
  for (const [k, v] of Object.entries(filters)) q = q.eq(k, v);
  const { data, error } = await q.maybeSingle();
  if (error) throw error;
  return data as T | null;
}

function blockSubject(run: RunRow, block: BlockRow | null, language: string): Subject {
  if (!block || block.status !== "ready" || !block.video_url) throw new FixError(409, "Ce bloc n'a pas encore de vidéo.");
  const plan = run.inputs?.plan?.find((p) => p.index === block.block_index);
  return {
    kind: "block", id: block.id, userId: run.user_id, attempt: block.attempt, seconds: block.seconds, video_url: block.video_url, language,
    lines: plan?.lines ?? [], owner: { run_id: run.id, block_id: block.id },
    busy: run.status === "assembling" ? "Le montage final est en cours : attendez qu'il se termine." : run.status === "cancelled" ? "Ce lancement est fermé." : null,
    unusable: !plan ? "Ce lancement est trop ancien : ses répliques ne sont pas enregistrées."
      : plan.text_changed ? "Le texte de ce bloc a changé depuis la vidéo : refaites le bloc, ou remettez l'ancien texte." : null,
    file: `podcast/multishot/${run.id}/${block.block_index}-${block.attempt}`,
  };
}

interface TakeRow { id: string; user_id: string; status: string; seconds: number; video_url: string | null; inputs: TakeInputs }
function takeSubject(take: TakeRow): Subject {
  if (take.status !== "ready" || !take.video_url) throw new FixError(409, "Cette prise n'a pas encore de vidéo.");
  const lines = spokenBy(take.inputs.script, characters(take.inputs));
  return {
    kind: "take", id: take.id, userId: take.user_id, attempt: 1, seconds: take.seconds, video_url: take.video_url, language: take.inputs.language,
    lines, owner: { take_id: take.id }, busy: null,
    unusable: take.inputs.mode === "extend" ? "Cette prise continue une autre vidéo : son début n'est pas dans le script." : lines.length === 0 ? "Aucune réplique dans le script de cette prise." : null,
    file: `single-take/${take.id}`,
  };
}

/** The video the page speaks about, only if it belongs to this administrator. */
export async function findSubject(service: Service, asked: { take_id?: unknown; run_id?: unknown; block?: unknown }, userId: string): Promise<Subject> {
  if (asked.take_id) {
    const take = await one<TakeRow>(service, SINGLE_TAKES, "id,user_id,status,seconds,video_url,inputs", { id: String(asked.take_id) });
    if (!take || take.user_id !== userId) throw new FixError(404, "Prise introuvable.");
    return takeSubject(take);
  }
  const run = await one<RunRow>(service, RUNS, "id,user_id,podcast_id,status,inputs", { id: String(asked.run_id ?? "") });
  if (!run || run.user_id !== userId) throw new FixError(404, "Lancement introuvable.");
  const [block, podcast] = await Promise.all([
    one<BlockRow>(service, BLOCKS, "*", { run_id: run.id, block_index: Number(asked.block) }),
    run.podcast_id ? one<{ language: string | null }>(service, "podcasts", "language", { id: run.podcast_id }) : null,
  ]);
  return blockSubject(run, block, podcast?.language?.slice(0, 2).toLowerCase() || "fr");
}

/** The video of a correction as it is now. Null when it is gone. */
export async function subjectOf(service: Service, fix: FixRow): Promise<Subject | null> {
  try {
    if (fix.take_id) return await findSubject(service, { take_id: fix.take_id }, fix.user_id);
    const block = await one<BlockRow>(service, BLOCKS, "block_index", { id: fix.block_id! });
    return block && await findSubject(service, { run_id: fix.run_id, block: block.block_index }, fix.user_id);
  } catch (e) { if (e instanceof FixError) return null; throw e; }
}

/** Puts one video in the place of another, only if that one is still there. */
export async function swapVideo(service: Service, subject: Subject, expected: string, url: string): Promise<boolean> {
  let q = service.from(subject.kind === "block" ? BLOCKS : SINGLE_TAKES).update({ video_url: url }).eq("id", subject.id).eq("status", "ready").eq("video_url", expected);
  if (subject.kind === "block") q = q.eq("attempt", subject.attempt);
  const { data, error } = await q.select("id").maybeSingle();
  if (error) throw error;
  return !!data;
}

/** Every correction of this video, as it was last rendered. */
export async function fixesOf(service: Service, subject: Subject): Promise<FixRow[]> {
  const { data, error } = await service.from(FIXES).select("*").eq(subject.kind === "block" ? "block_id" : "take_id", subject.id).order("created_at");
  if (error) throw error;
  return ((data ?? []) as FixRow[]).filter((f) => f.block_attempt === subject.attempt);
}

export const publicFix = (f: FixRow, currentUrl: string | null): Fix => ({
  id: f.id, line: f.line, text: f.request.text, status: f.status, progress: f.progress,
  takes: f.takes.map(({ from, to, doubts }) => ({ from, to, doubts })),
  choice: f.choice && { take: f.choice.take, shift: f.choice.shift, from: f.choice.from, to: f.choice.to, gain_db: f.choice.gain_db },
  applied: !!f.result_url && f.result_url === currentUrl, error: f.error_message, created_at: f.created_at, updated_at: f.updated_at,
});

/** The correction that made the current video, if any. */
export const madeBy = (fixes: FixRow[], url: string | null) => (url ? fixes.find((f) => f.result_url === url) : undefined);

/** The video a line is corrected on. A line already corrected starts again from the video before that correction. */
export function baseFor(fixes: FixRow[], line: number, currentUrl: string): string {
  const last = madeBy(fixes, currentUrl);
  return last && last.line === line && last.choice ? last.choice.base : currentUrl;
}
