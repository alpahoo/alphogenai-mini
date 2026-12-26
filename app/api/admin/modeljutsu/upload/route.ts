import { NextResponse } from "next/server";
import { v4 as uuidv4 } from "uuid";
import { fromBuffer as detectFromBuffer } from "file-type";
import { requireAdmin } from "@/app/api/admin/middleware";
import { createServiceClient } from "@/lib/supabase/service";

const MAX_VIDEO = 60 * 1024 * 1024;
const MAX_IMAGE = 10 * 1024 * 1024;
const MIME_EXT: Record<string, string> = { "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export async function POST(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  try {
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "No file provided" }, { status: 400 });
    const raw = Buffer.from(await file.arrayBuffer());
    const detected = await detectFromBuffer(raw);
    if (!detected || !MIME_EXT[detected.mime]) return NextResponse.json({ error: "Use MP4, WebM, MOV, PNG, JPG or WebP" }, { status: 400 });
    const limit = detected.mime.startsWith("video/") ? MAX_VIDEO : MAX_IMAGE;
    if (raw.length > limit) return NextResponse.json({ error: `File exceeds the ${limit / 1024 / 1024} MB limit` }, { status: 400 });
    const path = `${auth.user.id}/modeljutsu/${uuidv4()}.${MIME_EXT[detected.mime]}`;
    const db = createServiceClient();
    const { error } = await db.storage.from("modeljutsu-inputs").upload(path, raw, { contentType: detected.mime, upsert: false });
    if (error) return NextResponse.json({ error: "Storage upload failed" }, { status: 503 });
    const { data: signed, error: signError } = await db.storage.from("modeljutsu-inputs").createSignedUrl(path, 21600);
    if (signError || !signed?.signedUrl) return NextResponse.json({ error: "Signed URL generation failed" }, { status: 503 });
    return NextResponse.json({ storage_path: path, url: signed.signedUrl, mime: detected.mime });
  } catch { return NextResponse.json({ error: "Upload failed" }, { status: 400 }); }
}
