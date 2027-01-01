import { createHash, randomUUID, timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { downloadAndUploadToR2 } from "@/lib/r2";
import { createServiceClient } from "@/lib/supabase/service";
import { BLOCKS, BUCKET, FIXES, FixError, RUNS, workerSecret, type FixRow, type Service } from "@/lib/voice-fix-store";

/**
 * /api/voice-worker — the administrator's computer comes here to fetch the voice corrections and hand them back.
 * It always calls us: nothing is open on that computer. One secret key, and only this queue can be reached with it.
 */
export const maxDuration = 120;
const STALE_MS = 10 * 60_000;
const MAX_CLAIMS = 3;
const LINK_SECONDS = 3600;

const digest = (s: string) => createHash("sha256").update(s).digest();
function allowed(request: NextRequest): boolean {
  const secret = workerSecret();
  const given = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  return !!secret && timingSafeEqual(digest(given), digest(secret));
}

export async function POST(request: NextRequest) {
  if (!allowed(request)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const service = createServiceClient();
    if (body.action === "claim") return NextResponse.json({ job: await claim(service) });
    const fix = await mine(service, body);
    switch (body.action) {
      case "progress": await write(service, fix, { progress: Math.round(Math.min(99, Math.max(0, Number(body.progress) || 0))) }); break;
      case "takes": await saveTakes(service, fix, body.takes); break;
      case "saved": await apply(service, fix); break;
      case "failed": {
        const message = (typeof body.error === "string" && body.error.trim() ? body.error.trim() : "Le moteur de voix s'est arrêté.").slice(0, 300);
        await write(service, fix, { status: fix.status === "saving" ? "ready" : "failed", error_message: message, claim_id: null });
        break;
      }
      default: throw new FixError(400, "Action inconnue.");
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof FixError) return NextResponse.json({ error: e.message }, { status: e.status });
    console.error("[voice-worker]", e);
    return NextResponse.json({ error: "Erreur interne du serveur." }, { status: 500 });
  }
}

/** The oldest job. One left by a computer that went silent is taken again, three times at most. */
async function claim(service: Service) {
  const { data, error } = await service.from(FIXES).select("*").in("status", ["waiting", "save_waiting", "working", "saving"]).order("created_at");
  if (error) throw error;
  for (const fix of (data ?? []) as FixRow[]) {
    const busy = fix.status === "working" || fix.status === "saving";
    if (busy && Date.now() - Date.parse(fix.updated_at) < STALE_MS) continue;
    const saving = fix.status === "save_waiting" || fix.status === "saving";
    if (fix.claims >= MAX_CLAIMS) {
      await service.from(FIXES).update({ status: saving ? "ready" : "failed", error_message: "Le moteur de voix s'est arrêté trois fois sur cette demande.", claim_id: null })
        .eq("id", fix.id).eq("status", fix.status).eq("claims", fix.claims);
      continue;
    }
    const claimId = randomUUID();
    const { data: taken, error: takeError } = await service.from(FIXES)
      .update({ status: saving ? "saving" : "working", claim_id: claimId, claims: fix.claims + 1, progress: 0, error_message: null })
      .eq("id", fix.id).eq("status", fix.status).eq("claims", fix.claims).select("id").maybeSingle();
    if (takeError) throw takeError;
    if (!taken) continue;
    return { id: fix.id, claim_id: claimId, ...(saving ? await savingJob(service, fix, claimId) : await takesJob(service, fix, claimId)) };
  }
  return null;
}

const takePath = (fix: FixRow, claimId: string, n: number) => `${fix.user_id}/${fix.id}/${claimId}-${n}.wav`;
const videoPath = (fix: FixRow, claimId: string) => `${fix.user_id}/${fix.id}/${claimId}.mp4`;

async function uploadLink(service: Service, path: string): Promise<string> {
  const { data, error } = await service.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
  if (error) throw error;
  return data.signedUrl;
}
async function readLink(service: Service, path: string): Promise<string> {
  const { data, error } = await service.storage.from(BUCKET).createSignedUrl(path, LINK_SECONDS);
  if (error) throw error;
  return data.signedUrl;
}

async function takesJob(service: Service, fix: FixRow, claimId: string) {
  const uploads = await Promise.all(Array.from({ length: fix.request.takes }, (_, n) => uploadLink(service, takePath(fix, claimId, n))));
  return { kind: "takes" as const, request: fix.request, uploads };
}

async function savingJob(service: Service, fix: FixRow, claimId: string) {
  const { base, take, shift, from, to, gain_db } = fix.choice!;
  return {
    kind: "save" as const, video_url: base, take_url: await readLink(service, fix.takes[take].path), at: fix.takes[take].from + shift, from, to, gain_db,
    upload: await uploadLink(service, videoPath(fix, claimId)),
  };
}

/** The job, only for the computer that holds it now. */
async function mine(service: Service, body: Record<string, unknown>): Promise<FixRow> {
  const { data, error } = await service.from(FIXES).select("*").eq("id", String(body.id ?? "")).maybeSingle();
  if (error) throw error;
  const fix = data as FixRow | null;
  if (!fix || !fix.claim_id || fix.claim_id !== body.claim_id || !["working", "saving"].includes(fix.status)) throw new FixError(409, "Cette demande n'est plus à vous.");
  return fix;
}

async function write(service: Service, fix: FixRow, patch: Record<string, unknown>) {
  const { data, error } = await service.from(FIXES).update(patch).eq("id", fix.id).eq("status", fix.status).eq("claim_id", fix.claim_id!).select("id").maybeSingle();
  if (error) throw error;
  if (!data) throw new FixError(409, "Cette demande n'est plus à vous.");
}

async function saveTakes(service: Service, fix: FixRow, value: unknown) {
  if (fix.status !== "working" || !Array.isArray(value) || value.length === 0 || value.length > fix.request.takes) throw new FixError(400, "Prises invalides.");
  const takes = value.map((t: Record<string, unknown>) => {
    const { file, from, to } = t as { file: number; from: number; to: number };
    if (!Number.isInteger(file) || file < 0 || file >= fix.request.takes || !Number.isFinite(from) || !Number.isFinite(to) || from < 0 || to <= from) throw new FixError(400, "Prises invalides.");
    const doubts = Array.isArray(t.doubts) ? t.doubts.filter((d): d is string => typeof d === "string").slice(0, 5).map((d) => d.slice(0, 160)) : [];
    return { path: takePath(fix, fix.claim_id!, file), from, to, doubts };
  });
  await write(service, fix, { status: "ready", takes, progress: 100, claim_id: null, error_message: null });
}

/** The corrected video takes the place of the block's video, only if that one is still the expected one. */
async function apply(service: Service, fix: FixRow) {
  if (fix.status !== "saving" || !fix.choice) throw new FixError(400, "Rien à enregistrer.");
  const [{ data: run, error: runError }, { data: block, error: blockError }] = await Promise.all([
    service.from(RUNS).select("status").eq("id", fix.run_id).maybeSingle(),
    service.from(BLOCKS).select("block_index,attempt,status,video_url").eq("id", fix.block_id).maybeSingle(),
  ]);
  if (runError ?? blockError) throw runError ?? blockError;
  const still = block?.status === "ready" && block.attempt === fix.block_attempt && block.video_url === fix.choice.expected && run && !["assembling", "cancelled"].includes(run.status);
  const giveUp = () => write(service, fix, { status: "ready", claim_id: null, error_message: "Le bloc a changé pendant l'enregistrement : rien n'a été remplacé." });
  if (!still) return giveUp();
  const url = await downloadAndUploadToR2(await readLink(service, videoPath(fix, fix.claim_id!)), `podcast/multishot/${fix.run_id}/${block.block_index}-${block.attempt}-voix-${fix.claim_id}.mp4`);
  // Written first: the block must never show a corrected video whose original is unknown.
  const { error: urlError } = await service.from(FIXES).update({ result_url: url }).eq("id", fix.id).eq("claim_id", fix.claim_id!);
  if (urlError) throw urlError;
  const { data: replaced, error } = await service.from(BLOCKS).update({ video_url: url })
    .eq("id", fix.block_id).eq("attempt", fix.block_attempt).eq("status", "ready").eq("video_url", fix.choice.expected).select("id").maybeSingle();
  if (error) throw error;
  if (!replaced) return giveUp();
  await write(service, fix, { status: "ready", claim_id: null, progress: 100, error_message: null });
}
