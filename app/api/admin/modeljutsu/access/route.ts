import { NextResponse } from "next/server";
import { requireAdmin } from "@/app/api/admin/middleware";
import { InputError } from "@/lib/comfy/template";
import { MODELJUTSU_RUNTIME, parseAccessPatch } from "@/lib/modeljutsu/access";
import { readAccess } from "@/lib/modeljutsu/access-server";
import { createServiceClient } from "@/lib/supabase/service";

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
const forbidden = () => NextResponse.json({ error: "Ce compte n'est pas autorisé pour Model Jutsu" }, { status: 403, headers });
const unavailable = () => NextResponse.json({ error: "Réglages indisponibles pour le moment" }, { status: 503, headers });

export async function GET() {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  try {
    const access = await readAccess(auth.user);
    return access ? NextResponse.json(access, { headers }) : forbidden();
  } catch { return unavailable(); }
}

/** Only the account already authorized for this runtime can change its settings. */
export async function PATCH(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  let patch: Record<string, unknown>;
  try { patch = parseAccessPatch(await req.json()); }
  catch (error) { return NextResponse.json({ error: error instanceof InputError ? error.message : "Réglages invalides" }, { status: 400, headers }); }
  try {
    const { data, error } = await createServiceClient().from("comfy_runtime_gates").update(patch)
      .eq("runtime", MODELJUTSU_RUNTIME).eq("allowed_user_id", auth.user.id).select("runtime");
    if (error) return unavailable();
    if (!data?.length) return forbidden();
    return NextResponse.json(await readAccess(auth.user), { headers });
  } catch { return unavailable(); }
}
