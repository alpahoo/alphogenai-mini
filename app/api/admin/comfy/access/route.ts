import { NextResponse } from "next/server";
import { requireAdmin } from "@/app/api/admin/middleware";
import { InputError } from "@/lib/comfy/template";
import { parseAccessPatch } from "@/lib/comfy/access";
import { accessSlug } from "@/lib/comfy/access-engines";
import { readAccess, saveAccess } from "@/lib/comfy/access-server";

const headers = { "Cache-Control": "private, no-store", Vary: "Cookie" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });
const forbidden = () => fail("Ce compte n'est pas autorisé pour ce moteur", 403);
const unavailable = () => fail("Réglages indisponibles pour le moment", 503);
const engineOf = (req: Request) => accessSlug(new URL(req.url).searchParams.get("template"));

/** Settings and estimated spending of one GPU engine (`?template=`). */
export async function GET(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  const slug = engineOf(req); if (!slug) return fail("Moteur inconnu", 400);
  try {
    const access = await readAccess(slug, auth.user);
    return access ? NextResponse.json(access, { headers }) : forbidden();
  } catch { return unavailable(); }
}

/** Only the account already authorized for this engine can change its settings. */
export async function PATCH(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  const slug = engineOf(req); if (!slug) return fail("Moteur inconnu", 400);
  let patch: Record<string, unknown>;
  try { patch = parseAccessPatch(await req.json()); }
  catch (error) { return fail(error instanceof InputError ? error.message : "Réglages invalides", 400); }
  try {
    if (!await saveAccess(slug, auth.user.id, patch)) return forbidden();
    return NextResponse.json(await readAccess(slug, auth.user), { headers });
  } catch { return unavailable(); }
}
