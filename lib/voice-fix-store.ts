import type { createServiceClient } from "@/lib/supabase/service";
import type { Choice, Fix, FixStatus, Take } from "./voice-fix";

/** Server side of the voice corrections, shared by the page's route and the computer's route. */
export type Service = ReturnType<typeof createServiceClient>;
export const FIXES = "voice_fixes";
export const BLOCKS = "podcast_multishot_blocks";
export const RUNS = "podcast_multishot_runs";
export const BUCKET = "voice-fixes";

export type StoredTake = Take & { path: string };
export type StoredChoice = Choice & { /** The video the take is laid on. */ base: string; /** The video it will replace. */ expected: string };
export interface FixRow {
  id: string; user_id: string; run_id: string; block_id: string; block_attempt: number; line: number;
  request: { text: string; from: number; to: number; ref: { from: number; to: number; text: string }; takes: number; seed: number; video_url: string };
  status: FixStatus; takes: StoredTake[]; choice: StoredChoice | null; result_url: string | null; original_url: string;
  progress: number; claim_id: string | null; claims: number; error_message: string | null; created_at: string; updated_at: string;
}
export interface FixBlock { id: string; run_id: string; block_index: number; seconds: number; status: string; attempt: number; video_url: string | null }

/** The computer's key. Without it, the tool is closed on both sides. */
export const workerSecret = () => process.env.VOICE_STUDIO_WORKER_SECRET?.trim() || null;

export class FixError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function fixesOf(service: Service, runId: string): Promise<FixRow[]> {
  const { data, error } = await service.from(FIXES).select("*").eq("run_id", runId).order("created_at");
  if (error) throw error;
  return (data ?? []) as FixRow[];
}

export const publicFix = (f: FixRow, currentUrl: string | null): Fix => ({
  id: f.id, line: f.line, text: f.request.text, status: f.status, progress: f.progress,
  takes: f.takes.map(({ from, to, doubts }) => ({ from, to, doubts })),
  choice: f.choice && { take: f.choice.take, shift: f.choice.shift, from: f.choice.from, to: f.choice.to, gain_db: f.choice.gain_db },
  applied: !!f.result_url && f.result_url === currentUrl, error: f.error_message, created_at: f.created_at, updated_at: f.updated_at,
});

/** The correction that made the block's current video, if any. */
export const madeBy = (fixes: FixRow[], url: string | null) => (url ? fixes.find((f) => f.result_url === url) : undefined);

/** The video a line is corrected on. A line already corrected starts again from the video before that correction. */
export function baseFor(fixes: FixRow[], line: number, currentUrl: string): string {
  const last = madeBy(fixes, currentUrl);
  return last && last.line === line && last.choice ? last.choice.base : currentUrl;
}
