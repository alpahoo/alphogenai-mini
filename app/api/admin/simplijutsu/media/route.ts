import { NextResponse } from "next/server";
import { requireAdmin } from "@/app/api/admin/middleware";
import { privateHeaders } from "@/lib/comfy/admin";
import { ownFile } from "@/lib/comfy/simplijutsu";
import { SIMPLIJUTSU_RUNTIME } from "@/lib/simplijutsu/config";
import { BUCKET, UUID, refuse } from "@/lib/simplijutsu/server";
import { createServiceClient } from "@/lib/supabase/service";

const missing = () => refuse(404, "media_failed", "Fichier introuvable");

/** Stable address of a private file, for the page's players: a sent file (?path=) or a finished render (?run=, &download=1). */
export async function GET(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  const query = new URL(req.url).searchParams, path = query.get("path"), run = query.get("run"), db = createServiceClient();
  let bucket = BUCKET, key: string, download: string | undefined;
  if (run !== null) {
    if (!UUID.test(run)) return missing();
    const { data: found } = await db.from("comfy_runs").select("id").eq("id", run).eq("user_id", auth.user.id).eq("runtime", SIMPLIJUTSU_RUNTIME).eq("status", "done").maybeSingle();
    const { data: asset } = found ? await db.from("comfy_assets").select("storage_key").eq("run_id", run).eq("owner_id", auth.user.id).is("withdrawn_at", null).maybeSingle() : { data: null };
    if (!asset) return missing();
    bucket = "comfy-outputs"; key = String(asset.storage_key);
    if (query.get("download") === "1") download = `alphogen-${run.slice(0, 8)}.mp4`;
  } else if (ownFile(path, auth.user.id)) key = path;
  else return missing();
  const { data, error } = await db.storage.from(bucket).createSignedUrl(key, 3600, download ? { download } : undefined);
  if (error || !data?.signedUrl) return missing();
  return NextResponse.redirect(data.signedUrl, { status: 302, headers: privateHeaders });
}
