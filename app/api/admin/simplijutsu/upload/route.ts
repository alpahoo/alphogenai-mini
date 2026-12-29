import { requireAdmin } from "@/app/api/admin/middleware";
import { FILE_TYPES, MAX_FILE_BYTES } from "@/lib/simplijutsu/config";
import { BUCKET, answer, refuse, simplijutsuEnabled, switchedOff } from "@/lib/simplijutsu/server";
import { createServiceClient } from "@/lib/supabase/service";

/** One-time upload link to the administrator's own private folder: the site's own routes cannot receive files over about 4.5 MB. */
export async function POST(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  if (!simplijutsuEnabled()) return switchedOff();
  const body = await req.json().catch(() => null) as { mime?: unknown; size?: unknown } | null;
  const ext = typeof body?.mime === "string" && Object.hasOwn(FILE_TYPES, body.mime) ? FILE_TYPES[body.mime] : null;
  if (!ext) return refuse(400, "media_failed", "Formats acceptés : MP4, MOV, WebM, PNG, JPG, WebP.");
  if (typeof body?.size !== "number" || !Number.isInteger(body.size) || body.size <= 0) return refuse(400, "media_failed", "Ce fichier est vide.");
  if (body.size > MAX_FILE_BYTES) return refuse(400, "too_large", `La limite est de ${MAX_FILE_BYTES / 1024 / 1024} Mo par fichier.`);
  const path = `${auth.user.id}/simplijutsu/${crypto.randomUUID()}.${ext}`;
  const { data, error } = await createServiceClient().storage.from(BUCKET).createSignedUploadUrl(path, { upsert: false });
  if (error || !data?.token) return refuse(503, "host_timeout", "L'envoi de fichiers est indisponible.");
  return answer({ bucket: BUCKET, path, token: data.token });
}
