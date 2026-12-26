import { NextResponse } from "next/server";
import { v4 as uuidv4 } from "uuid";
import { requireAdmin } from "@/app/api/admin/middleware";
import { createServiceClient } from "@/lib/supabase/service";

const BUCKET = "modeljutsu-inputs";
const MAX_VIDEO = 60 * 1024 * 1024;
const VIDEO_EXT: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" };

/** One-time upload link to the administrator's own private folder. The bucket enforces the same type and size limits. */
export async function POST(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  const body = await req.json().catch(() => null) as { mime?: unknown; size?: unknown } | null;
  const ext = typeof body?.mime === "string" && Object.hasOwn(VIDEO_EXT, body.mime) ? VIDEO_EXT[body.mime] : null;
  if (!ext) return NextResponse.json({ error: "Use MP4, WebM or MOV" }, { status: 400 });
  if (typeof body?.size !== "number" || !Number.isInteger(body.size) || body.size <= 0 || body.size > MAX_VIDEO)
    return NextResponse.json({ error: "Video exceeds the 60 MB limit" }, { status: 400 });
  const path = `${auth.user.id}/modeljutsu/${uuidv4()}.${ext}`;
  const { data, error } = await createServiceClient().storage.from(BUCKET).createSignedUploadUrl(path, { upsert: false });
  if (error || !data?.token) return NextResponse.json({ error: "Upload link unavailable" }, { status: 503 });
  return NextResponse.json({ bucket: BUCKET, storage_path: path, token: data.token }, { headers: { "Cache-Control": "private, no-store" } });
}
