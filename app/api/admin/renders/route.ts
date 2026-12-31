import { NextResponse } from "next/server";
import { requireAdmin } from "@/app/api/admin/middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { privateHeaders } from "@/lib/comfy/admin";
import { expireOverdueRuns } from "@/lib/comfy/run-state";
import { TOMBSTONE_FILTER } from "@/lib/comfy/tombstone";
import { fromComfy, fromJob, fromPodcast, fromTake, type ComfyRow, type JobRow, type PodcastRow, type RenderItem, type TakeRow } from "@/lib/renders";

const EACH = 20;

/**
 * The calling administrator's own renders, from every tool, newest first. It starts nothing and pays nothing.
 * A source that cannot be read is named in `missing`: the others are still shown.
 */
export async function GET() {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  const db = createServiceClient();
  const mine = (table: string, columns: string) => db.from(table).select(columns).eq("user_id", auth.user.id);

  const sources: [string, () => Promise<RenderItem[]>][] = [
    ["studios", async () => {
      // As in the history: a run past its deadline must not be shown as live.
      if (!(await expireOverdueRuns(db, auth.user.id))) throw new Error("overdue runs");
      return rows<ComfyRow>(await mine("comfy_runs", "id,status,error_code,runtime,progress,params_effective,created_at,finished_at")
        .is(TOMBSTONE_FILTER, null).order("created_at", { ascending: false }).limit(EACH)).map(fromComfy);
    }],
    ["plan unique", async () => rows<TakeRow>(await mine("single_takes", "id,status,seconds,resolution,cents,billed_cents,error_message,created_at,updated_at,inputs")
      .order("created_at", { ascending: false }).limit(EACH)).map((r) => fromTake(r))],
    ["podcast", async () => rows<PodcastRow>(await mine("podcast_multishot_runs", "id,status,reserved_cents,error_message,created_at,updated_at,podcasts(title),podcast_multishot_blocks(status)")
      .order("created_at", { ascending: false }).limit(EACH)).map(fromPodcast)],
    // The studios' runs also have a row here ("comfy:…"): they are already listed above. A colon is reserved in this filter.
    ["espace client", async () => rows<JobRow>(await mine("jobs", "id,status,prompt,engine_used,error_message,created_at,updated_at")
      .or("engine_used.is.null,engine_used.not.like.comfy*").order("created_at", { ascending: false }).limit(EACH)).map(fromJob)],
  ];
  const missing: string[] = [];
  const lists = await Promise.all(sources.map(async ([name, read]) => {
    try { return await read(); } catch (e) { console.warn("[renders]", name, e); missing.push(name); return []; }
  }));
  const items = lists.flat().sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  return NextResponse.json({ items, missing }, { headers: privateHeaders });
}

function rows<T>({ data, error }: { data: unknown; error: unknown }): T[] {
  if (error) throw error;
  return (data ?? []) as T[];
}
