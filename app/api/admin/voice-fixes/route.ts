import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { passVideo } from "@/lib/video-sound";
import { LINE_MAX, TAKES, TEXT_MAX, isOpen, lineWindow, readChoice, readSpans, voiceSamples } from "@/lib/voice-fix";
import { BLOCKS, BUCKET, FIXES, FixError, RUNS, baseFor, fixesOf, madeBy, publicFix, workerSecret, type FixBlock, type FixRow, type Service } from "@/lib/voice-fix-store";

/**
 * /api/admin/voice-fixes — says one line of a podcast block again. Admin only, free.
 * This route only writes what is asked: the administrator's computer fetches it from /api/voice-worker.
 * The block's video is replaced only after « keep », and its first video can always be put back.
 */
export const maxDuration = 60;

interface Run { id: string; user_id: string; status: string; inputs: { plan?: { index: number; text_changed?: boolean; lines: { role: string; text: string }[] }[] } }

async function loadRun(service: Service, id: unknown, userId: string): Promise<Run> {
  const { data, error } = await service.from(RUNS).select("id,user_id,status,inputs").eq("id", String(id ?? "")).maybeSingle();
  if (error) throw error;
  if (!data || data.user_id !== userId) throw new FixError(404, "Lancement introuvable.");
  return data as Run;
}

async function loadBlock(service: Service, runId: string, index: unknown): Promise<FixBlock & { video_url: string }> {
  const { data, error } = await service.from(BLOCKS).select("*").eq("run_id", runId).eq("block_index", Number(index)).maybeSingle();
  if (error) throw error;
  if (!data || data.status !== "ready" || !data.video_url) throw new FixError(409, "Ce bloc n'a pas encore de vidéo.");
  return data as FixBlock & { video_url: string };
}

/** The video may only change while nobody is joining the blocks. */
function mustBeStill(run: Run) {
  if (run.status === "assembling") throw new FixError(409, "Le montage final est en cours : attendez qu'il se termine.");
  if (run.status === "cancelled") throw new FixError(409, "Ce lancement est fermé.");
}

async function list(service: Service, run: Run, index: unknown) {
  const block = await loadBlock(service, run.id, index);
  const fixes = (await fixesOf(service, run.id)).filter((f) => f.block_id === block.id && f.block_attempt === block.attempt && f.status !== "cancelled");
  return { enabled: !!workerSecret(), video_url: block.video_url, corrected: !!madeBy(fixes, block.video_url), fixes: fixes.map((f) => publicFix(f, block.video_url)) };
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  try {
    const service = createServiceClient();
    const q = new URL(request.url).searchParams;
    const run = await loadRun(service, q.get("run_id"), auth.user.id);
    const line = q.get("sound"), take = q.get("take");
    if (take !== null) {
      const found = (await fixesOf(service, run.id)).find((f) => f.id === q.get("id"))?.takes[Number(take)];
      if (!found) throw new FixError(404, "Cette prise n'existe pas.");
      const { data, error } = await service.storage.from(BUCKET).download(found.path);
      if (error) throw error;
      return new Response(data, { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=3600" } });
    }
    if (line !== null) {
      const block = await loadBlock(service, run.id, q.get("block"));
      return await passVideo(baseFor(await fixesOf(service, run.id), Number(line), block.video_url));
    }
    return NextResponse.json(await list(service, run, q.get("block")));
  } catch (e) { return failure(e); }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const service = createServiceClient();
    const run = await loadRun(service, body.run_id, auth.user.id);
    switch (body.action) {
      case "create": await create(service, run, body); break;
      case "keep": await keep(service, run, body); break;
      case "restore": await restore(service, run, body); break;
      case "cancel": await cancel(service, run, body); break;
      default: throw new FixError(400, "Action inconnue.");
    }
    return NextResponse.json(await list(service, run, body.block_index));
  } catch (e) { return failure(e); }
}

async function create(service: Service, run: Run, body: Record<string, unknown>) {
  if (!workerSecret()) throw new FixError(409, "Le moteur de voix n'est pas encore relié : VOICE_STUDIO_WORKER_SECRET manque dans Vercel.");
  mustBeStill(run);
  const block = await loadBlock(service, run.id, body.block_index);
  const stored = run.inputs.plan?.find((p) => p.index === block.block_index);
  if (!stored) throw new FixError(409, "Ce lancement est trop ancien : ses répliques ne sont pas enregistrées.");
  if (stored.text_changed) throw new FixError(409, "Le texte de ce bloc a changé depuis la vidéo : refaites le bloc, ou remettez l'ancien texte.");
  const spans = readSpans(body.spans, stored.lines.length, block.seconds);
  const line = Number(body.line);
  if (!spans || !spans[line]) throw new FixError(400, "Les répliques ne sont pas encore repérées dans la vidéo.");
  const text = typeof body.text === "string" ? body.text.replace(/\s+/g, " ").trim() : "";
  if (!text || text.length > TEXT_MAX) throw new FixError(400, `Le texte doit faire de 1 à ${TEXT_MAX} caractères.`);
  const lines = stored.lines.map((l, i) => ({ ...spans[i], role: l.role, text: l.text }));
  const samples = voiceSamples(lines, line);
  const ref = body.sample === undefined ? samples[0] : samples.find((i) => i === body.sample);
  if (ref === undefined) throw new FixError(409, "Il faut au moins 3 secondes de la voix de cette personne dans le bloc pour la copier.");
  const window = lineWindow(spans, line, block.seconds);
  if (window.to - window.from > LINE_MAX) throw new FixError(409, `Cette réplique dépasse ${LINE_MAX} secondes.`);

  const fixes = (await fixesOf(service, run.id)).filter((f) => f.block_id === block.id && f.block_attempt === block.attempt);
  const { error } = await service.from(FIXES).insert({
    user_id: run.user_id, run_id: run.id, block_id: block.id, block_attempt: block.attempt, line,
    request: {
      text, ...window, ref: { ...lineWindow(spans, ref, block.seconds), text: lines[ref].text }, takes: TAKES,
      seed: 1 + TAKES * fixes.filter((f) => f.line === line).length, // new takes, not the same ones again
      video_url: baseFor(fixes, line, block.video_url),
    },
    original_url: madeBy(fixes, block.video_url)?.original_url ?? block.video_url,
  });
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new FixError(409, "Une correction est déjà en cours sur ce bloc.");
    throw error;
  }
}

async function findFix(service: Service, run: Run, id: unknown) {
  const fixes = await fixesOf(service, run.id);
  const fix = fixes.find((f) => f.id === id);
  if (!fix) throw new FixError(404, "Correction introuvable.");
  return { fix, fixes };
}

async function keep(service: Service, run: Run, body: Record<string, unknown>) {
  mustBeStill(run);
  const { fix, fixes } = await findFix(service, run, body.id);
  const block = await loadBlock(service, run.id, body.block_index);
  if (fix.status !== "ready") throw new FixError(409, "Ces prises ne sont pas prêtes.");
  if (fix.block_id !== block.id || fix.block_attempt !== block.attempt) throw new FixError(409, "Ce bloc a été refait depuis : ces prises ne lui correspondent plus.");
  const choice = readChoice(body, fix.takes, block.seconds);
  if (!choice) throw new FixError(400, "Réglages de la voix invalides.");
  await change(service, fix, {
    status: "save_waiting", progress: 0, claims: 0, error_message: null,
    choice: { ...choice, base: baseFor(fixes, fix.line, block.video_url), expected: block.video_url },
    original_url: madeBy(fixes, block.video_url)?.original_url ?? block.video_url,
  });
}

/** Puts back the video as the provider made it, without any correction. */
async function restore(service: Service, run: Run, body: Record<string, unknown>) {
  mustBeStill(run);
  const block = await loadBlock(service, run.id, body.block_index);
  const fixes = (await fixesOf(service, run.id)).filter((f) => f.block_id === block.id);
  if (fixes.some((f) => f.status === "save_waiting" || f.status === "saving")) throw new FixError(409, "Une correction est en cours d'enregistrement : attendez un instant.");
  const last = madeBy(fixes, block.video_url);
  if (!last) throw new FixError(409, "Ce bloc est déjà dans sa version d'origine.");
  const { data, error } = await service.from(BLOCKS).update({ video_url: last.original_url })
    .eq("id", block.id).eq("attempt", block.attempt).eq("status", "ready").eq("video_url", block.video_url).select("id").maybeSingle();
  if (error) throw error;
  if (!data) throw new FixError(409, "Ce bloc vient de changer : rechargez la page.");
}

async function cancel(service: Service, run: Run, body: Record<string, unknown>) {
  const { fix } = await findFix(service, run, body.id);
  if (!isOpen(fix)) throw new FixError(409, "Cette demande est déjà terminée.");
  // Takes already made are never lost by giving up on their recording.
  await change(service, fix, { status: fix.takes.length > 0 ? "ready" : "cancelled", claim_id: null });
}

async function change(service: Service, fix: FixRow, patch: Record<string, unknown>) {
  const { data, error } = await service.from(FIXES).update(patch).eq("id", fix.id).eq("status", fix.status).select("id").maybeSingle();
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new FixError(409, "Une correction est déjà en cours sur ce bloc.");
    throw error;
  }
  if (!data) throw new FixError(409, "Cette correction vient de changer : réessayez.");
}

function failure(e: unknown) {
  if (e instanceof FixError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error("[voice-fixes]", e);
  return NextResponse.json({ error: "Erreur interne du serveur." }, { status: 500 });
}
