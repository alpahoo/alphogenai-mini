import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { passVideo } from "@/lib/video-sound";
import { LINE_MAX, TAKES, TEXT_MAX, VOICE_LANGUAGES, isOpen, lineWindow, readChoice, readSpans, sampleOf, voiceSamples } from "@/lib/voice-fix";
import { BUCKET, FIXES, FixError, baseFor, findSubject, fixesOf, madeBy, publicFix, swapVideo, workerSecret, type FixRow, type Service, type Subject } from "@/lib/voice-fix-store";

/**
 * /api/admin/voice-fixes — says one line of a podcast block or of a single take again. Admin only, free.
 * This route only writes what is asked: the administrator's computer fetches it from /api/voice-worker.
 * The video is replaced only after « keep », and its first video can always be put back.
 */
export const maxDuration = 60;

async function list(service: Service, subject: Subject) {
  const fixes = (await fixesOf(service, subject)).filter((f) => f.status !== "cancelled");
  return { enabled: !!workerSecret(), video_url: subject.video_url, corrected: !!madeBy(fixes, subject.video_url), fixes: fixes.map((f) => publicFix(f, subject.video_url)) };
}

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  try {
    const service = createServiceClient();
    const q = new URL(request.url).searchParams;
    const subject = await findSubject(service, { take_id: q.get("take_id"), run_id: q.get("run_id"), block: q.get("block") }, auth.user.id);
    const line = q.get("sound"), take = q.get("take");
    if (take !== null) {
      const found = (await fixesOf(service, subject)).find((f) => f.id === q.get("id"))?.takes[Number(take)];
      if (!found) throw new FixError(404, "Cette prise n'existe pas.");
      const { data, error } = await service.storage.from(BUCKET).download(found.path);
      if (error) throw error;
      return new Response(data, { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, max-age=3600" } });
    }
    if (line !== null) return await passVideo(baseFor(await fixesOf(service, subject), Number(line), subject.video_url));
    return NextResponse.json(await list(service, subject));
  } catch (e) { return failure(e); }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const service = createServiceClient();
    const asked = { take_id: body.take_id, run_id: body.run_id, block: body.block_index };
    const subject = await findSubject(service, asked, auth.user.id);
    switch (body.action) {
      case "create": await create(service, subject, body); break;
      case "keep": await keep(service, subject, body); break;
      case "restore": await restore(service, subject); break;
      case "cancel": await cancel(service, subject, body); break;
      default: throw new FixError(400, "Action inconnue.");
    }
    return NextResponse.json(await list(service, await findSubject(service, asked, auth.user.id)));
  } catch (e) { return failure(e); }
}

/** A podcast's video may only change while nobody is joining its blocks. */
function mustBeStill(subject: Subject) {
  if (subject.busy) throw new FixError(409, subject.busy);
}

async function create(service: Service, subject: Subject, body: Record<string, unknown>) {
  if (!workerSecret()) throw new FixError(409, "Le moteur de voix n'est pas encore relié : VOICE_STUDIO_WORKER_SECRET manque dans Vercel.");
  mustBeStill(subject);
  if (subject.unusable) throw new FixError(409, subject.unusable);
  if (!VOICE_LANGUAGES.includes(subject.language)) throw new FixError(409, "Le moteur de voix ne parle pas encore cette langue.");
  const spans = readSpans(body.spans, subject.lines.length, subject.seconds);
  const line = Number(body.line);
  if (!spans || !spans[line]) throw new FixError(400, "Les répliques ne sont pas encore repérées dans la vidéo.");
  const text = typeof body.text === "string" ? body.text.replace(/\s+/g, " ").trim() : "";
  if (!text || text.length > TEXT_MAX) throw new FixError(400, `Le texte doit faire de 1 à ${TEXT_MAX} caractères.`);
  const lines = subject.lines.map((l, i) => ({ ...spans[i], role: l.role, text: l.text }));
  const samples = voiceSamples(lines, line);
  const sample = body.sample === undefined ? samples[0] : samples.find((i) => i === body.sample);
  if (sample === undefined) throw new FixError(409, "Il faut au moins 3 secondes de la voix de cette personne dans la vidéo pour la copier.");
  const window = lineWindow(spans, line, subject.seconds);
  if (window.to - window.from > LINE_MAX) throw new FixError(409, `Cette réplique dépasse ${LINE_MAX} secondes.`);

  const fixes = await fixesOf(service, subject);
  const { error } = await service.from(FIXES).insert({
    user_id: subject.userId, ...subject.owner, block_attempt: subject.attempt, line,
    request: {
      text, ...window, ref: sampleOf(lines, line, sample, subject.seconds), takes: TAKES,
      seed: 1 + TAKES * fixes.filter((f) => f.line === line).length, // new takes, not the same ones again
      language: subject.language, video_url: baseFor(fixes, line, subject.video_url),
    },
    original_url: madeBy(fixes, subject.video_url)?.original_url ?? subject.video_url,
  });
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new FixError(409, "Une correction est déjà en cours sur cette vidéo.");
    throw error;
  }
}

async function findFix(service: Service, subject: Subject, id: unknown) {
  const fixes = await fixesOf(service, subject);
  const fix = fixes.find((f) => f.id === id);
  if (!fix) throw new FixError(404, "Correction introuvable : la vidéo a peut-être été refaite depuis.");
  return { fix, fixes };
}

async function keep(service: Service, subject: Subject, body: Record<string, unknown>) {
  mustBeStill(subject);
  const { fix, fixes } = await findFix(service, subject, body.id);
  if (fix.status !== "ready") throw new FixError(409, "Ces prises ne sont pas prêtes.");
  const choice = readChoice(body, fix.takes, subject.seconds);
  if (!choice) throw new FixError(400, "Réglages de la voix invalides.");
  await change(service, fix, {
    status: "save_waiting", progress: 0, claims: 0, error_message: null,
    choice: { ...choice, base: baseFor(fixes, fix.line, subject.video_url), expected: subject.video_url },
    original_url: madeBy(fixes, subject.video_url)?.original_url ?? subject.video_url,
  });
}

/** Puts back the video as the provider made it, without any correction. */
async function restore(service: Service, subject: Subject) {
  mustBeStill(subject);
  const fixes = await fixesOf(service, subject);
  if (fixes.some((f) => f.status === "save_waiting" || f.status === "saving")) throw new FixError(409, "Une correction est en cours d'enregistrement : attendez un instant.");
  const last = madeBy(fixes, subject.video_url);
  if (!last) throw new FixError(409, "Cette vidéo est déjà dans sa version d'origine.");
  if (!await swapVideo(service, subject, subject.video_url, last.original_url)) throw new FixError(409, "Cette vidéo vient de changer : rechargez la page.");
}

async function cancel(service: Service, subject: Subject, body: Record<string, unknown>) {
  const { fix } = await findFix(service, subject, body.id);
  if (!isOpen(fix)) throw new FixError(409, "Cette demande est déjà terminée.");
  // Takes already made are never lost by giving up on their recording.
  await change(service, fix, { status: fix.takes.length > 0 ? "ready" : "cancelled", claim_id: null });
}

async function change(service: Service, fix: FixRow, patch: Record<string, unknown>) {
  const { data, error } = await service.from(FIXES).update(patch).eq("id", fix.id).eq("status", fix.status).select("id").maybeSingle();
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new FixError(409, "Une correction est déjà en cours sur cette vidéo.");
    throw error;
  }
  if (!data) throw new FixError(409, "Cette correction vient de changer : réessayez.");
}

function failure(e: unknown) {
  if (e instanceof FixError) return NextResponse.json({ error: e.message }, { status: e.status });
  console.error("[voice-fixes]", e);
  return NextResponse.json({ error: "Erreur interne du serveur." }, { status: 500 });
}
