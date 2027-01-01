import { NextResponse } from "next/server";
import { requireAdmin } from "@/app/api/admin/middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { privateHeaders } from "@/lib/comfy/admin";
import { deliveredRunIds, expireOverdueRuns, publicRun } from "@/lib/comfy/run-state";
import { ACCESS_ENGINES, accessSlug } from "@/lib/comfy/access-engines";
import { TOMBSTONE_FILTER } from "@/lib/comfy/tombstone";

const MAX_LIMIT = 50;

/** The calling admin's own ComfyUI runs, newest first. With `?previews=1`, finished videos carry a 10-minute private link for their thumbnail. */
export async function GET(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  const url = new URL(req.url);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "30", 10) || 30));
  const db = createServiceClient();
  // An abandoned run past its deadline must not stay active (it would keep Generate disabled and the job slot taken).
  // If overdue runs cannot be checked, a stale "active" run could be shown as live: fail explicitly, never silently.
  if (!(await expireOverdueRuns(db, auth.user.id))) return NextResponse.json({ error: "History unavailable" }, { status: 503, headers: privateHeaders });
  // One engine only (`?template=`), for its own page; unknown values are ignored.
  const engine = accessSlug(url.searchParams.get("template"));
  const query = db.from("comfy_runs")
    .select("id,job_id,status,error_code,generation_seconds,params_effective,created_at,finished_at,template_version,runtime,finance_status,modal_call_id")
    .eq("user_id", auth.user.id).is(TOMBSTONE_FILTER, null);
  const { data: runs, error } = await (engine ? query.eq("runtime", ACCESS_ENGINES[engine].runtime) : query).order("created_at", { ascending: false }).limit(limit);
  if (error) return NextResponse.json({ error: "History unavailable" }, { status: 503, headers: privateHeaders });
  const ids = (runs ?? []).map(r => r.id);
  let assets: { id: string; run_id: string; role: string; mime: string; storage_key?: string }[] = [];
  if (ids.length) {
    const { data, error: assetError } = await db.from("comfy_assets").select("id,run_id,role,mime,storage_key")
      .in("run_id", ids).eq("owner_id", auth.user.id).is("withdrawn_at", null);
    if (assetError) return NextResponse.json({ error: "History unavailable" }, { status: 503, headers: privateHeaders });
    assets = data ?? [];
  }
  const shown = url.searchParams.get("previews") === "1" ? assets.filter(a => a.role === "final" && a.mime === "video/mp4" && a.storage_key && runs?.some(r => r.id === a.run_id && r.status === "done")) : [];
  // A missing thumbnail is not an error: the history stays usable.
  const signed = shown.length ? (await db.storage.from("comfy-outputs").createSignedUrls(shown.map(a => a.storage_key!), 600)).data ?? [] : [];
  const previews = new Map(shown.map((a, i) => [a.run_id, signed[i]?.signedUrl ?? null]));
  const delivered = await deliveredRunIds(db, ids);
  const items = (runs ?? []).map(run => ({
    ...publicRun(run, delivered),
    // Same rule as the run route: outputs are listed only for completed runs.
    assets: run.status === "done" ? assets.filter(a => a.run_id === run.id).map(({ id, role, mime }) => ({ id, role, mime })) : [],
    ...(previews.get(run.id) ? { preview_url: previews.get(run.id) } : {}),
  }));
  return NextResponse.json({ items }, { headers: privateHeaders });
}
