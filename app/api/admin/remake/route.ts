import { NextResponse } from "next/server";
import { requireAdmin } from "@/app/api/admin/middleware";
import { dispatchRun, privateHeaders as headers, runtimeGateState } from "@/lib/comfy/admin";
import { resolveRemake } from "@/lib/comfy/remake";
import { InputError } from "@/lib/comfy/template";
import { screenPrompt } from "@/lib/content-policy";
import { REMAKE_RUNTIME, RemakeInputError, MAX_KEYFRAMES, isProvider, parseScene, sceneProblems } from "@/lib/remake/config";
import { NotFoundError, createProject, describeProject, loadProject, prepareProject, projectView, readyMedia, refreshImage, saveScene, startPaintings, modalImagesEnabled, type ImageRow } from "@/lib/remake/store";
import { createServiceClient } from "@/lib/supabase/service";

/**
 * /api/admin/remake: character replacement in one take. Admin only, closed by default.
 *
 *   GET                      last projects, or one of them (?id=)
 *   POST create, prepare     free: clip, contact sheet, photos
 *   POST describe, save      free: texts drafted by a language model, then edited by the administrator
 *   POST paint               asks ONE picture of Metaso (free quota) or MuAPI (billed), or 1 to 4 of our own GPU
 *   POST poll                free: moves the pictures being made forward
 *   POST render              reserves and starts ONE GPU render from the approved pictures
 */
export const maxDuration = 180;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class Refusal extends Error { constructor(readonly status: number, message: string) { super(message); } }
const uuid = (value: unknown): string => {
  const text = typeof value === "string" ? value.toLowerCase() : "";
  if (!UUID.test(text)) throw new Refusal(400, "Demande invalide");
  return text;
};
const enabled = () => process.env.COMFY_REMAKE_ENABLED === "true";
function failure(error: unknown) {
  const [status, message] = error instanceof Refusal ? [error.status, error.message]
    : error instanceof NotFoundError ? [404, error.message]
    : error instanceof RemakeInputError || error instanceof InputError ? [400, error.message]
    : [500, "Une erreur est survenue. Réessaie."];
  if (status === 500) console.error("remake_route_failed", error instanceof Error ? error.message.slice(0, 200) : "");
  return NextResponse.json({ error: message }, { status, headers });
}

/** The same authorization as a render: a picture may use a paid provider. */
async function requireOpen(userId: string) {
  const state = await runtimeGateState(userId, REMAKE_RUNTIME, "COMFY_REMAKE_ENABLED");
  if (!state.ready) throw new Refusal(503, state.blockers.some(b => b.code === "expired") ? "Autorisation expirée : choisis une nouvelle date de fin en bas de page." : "Viggle Remake n'est pas ouvert pour ce compte. Vérifie les réglages en bas de page.");
}

export async function GET(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  try {
    if (!enabled()) return NextResponse.json({ enabled: false, projects: [] }, { headers });
    const db = createServiceClient(), id = new URL(req.url).searchParams.get("id");
    if (id) return NextResponse.json({ project: await projectView(db, await loadProject(db, uuid(id), auth.user.id)) }, { headers });
    const [projects, metaso] = await Promise.all([
      db.from("remake_projects").select("id,status,created_at").eq("user_id", auth.user.id).order("created_at", { ascending: false }).limit(12),
      db.from("remake_images").select("id", { count: "exact", head: true }).eq("user_id", auth.user.id).eq("provider", "metaso").in("status", ["processing", "ready"]),
    ]);
    if (projects.error || metaso.error) throw new Error("Projects unavailable");
    return NextResponse.json({ enabled: true, projects: projects.data, metaso_images: metaso.count ?? 0, modal_images: modalImagesEnabled() }, { headers });
  } catch (error) { return failure(error); }
}

export async function POST(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  try {
    if (!enabled()) throw new Refusal(503, "Viggle Remake est désactivé sur le serveur.");
    const text = await req.text();
    if (text.length > 32_768) throw new Refusal(413, "Demande trop longue");
    let body: Record<string, unknown> | null = null;
    try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* handled below */ }
    if (!body || typeof body !== "object") throw new Refusal(400, "Demande invalide");
    const db = createServiceClient(), userId = auth.user.id, id = uuid(body.id);

    if (body.action === "create") {
      await requireOpen(userId);
      const own = (path: unknown): path is string => typeof path === "string" && path.startsWith(`${userId}/modeljutsu/`) && !path.includes("..");
      const photos = Array.isArray(body.photos) ? body.photos : [];
      if (!own(body.source) || !/\.(mp4|mov|webm)$/i.test(body.source)) throw new Refusal(400, "Ajoute la vidéo de départ.");
      if (photos.length < 1 || photos.length > 2 || !photos.every(own)) throw new Refusal(400, "Ajoute une ou deux photos du nouveau personnage.");
      if (body.consent !== true) throw new Refusal(400, "Confirme que les personnes sont des personnages IA ou qu'elles ont donné leur accord.");
      await createProject(db, userId, { id, source: body.source, photos });
    }
    const project = await loadProject(db, id, userId);
    const view = async () => NextResponse.json({ project: await projectView(db, await loadProject(db, id, userId)) }, { headers });

    switch (body.action) {
      case "create":
      case "prepare":
        if (project.status !== "ready") await prepareProject(db, project);
        return await view();
      case "describe": await describeProject(db, project); return await view();
      case "save": await saveScene(db, project, body.scene); return await view();
      case "paint": {
        await requireOpen(userId);
        const provider = body.provider;
        if (!isProvider(provider)) throw new Refusal(400, "Choisis un outil de retouche.");
        if (provider === "modal" && !modalImagesEnabled()) throw new Refusal(503, "La retouche sur Modal n'est pas encore ouverte.");
        const asked = Array.isArray(body.pictures) ? body.pictures as { image_id?: unknown; frame?: unknown }[] : [];
        if (!asked.length || asked.length > (provider === "modal" ? MAX_KEYFRAMES : 1) || new Set(asked.map(p => p?.frame)).size !== asked.length) throw new Refusal(400, "Demande invalide");
        const scene = parseScene(body.scene, readyMedia(project).frames), problems = sceneProblems(scene);
        if (problems.length) throw new Refusal(400, `Il manque : ${problems.join(", ")}.`);
        const wanted = asked.map(picture => {
          const keyframe = scene.keyframes.find(k => k.frame === picture.frame);
          if (!keyframe) throw new Refusal(400, "Image clé inconnue.");
          return { id: uuid(picture.image_id), keyframe };
        });
        if (screenPrompt(Object.values(scene).filter(v => typeof v === "string").join(" ")).blocked) throw new Refusal(400, "Ces descriptions ne respectent pas les règles de contenu du site.");
        await saveScene(db, project, scene);
        await startPaintings(db, project, { wanted, provider, scene });
        return await view();
      }
      case "poll": {
        const { data, error } = await db.from("remake_images").select("*").eq("project_id", id).in("status", ["submitting", "processing"]).limit(8);
        if (error) throw error;
        await Promise.all((data as ImageRow[]).map(row => refreshImage(db, row)));
        return await view();
      }
      case "render": return await render(db, userId, project, body);
      default: throw new Refusal(400, "Demande inconnue");
    }
  } catch (error) { return failure(error); }
}

async function render(db: ReturnType<typeof createServiceClient>, userId: string, project: Awaited<ReturnType<typeof loadProject>>, body: Record<string, unknown>) {
  await requireOpen(userId);
  const media = readyMedia(project), ids = Array.isArray(body.image_ids) ? body.image_ids.map(uuid) : [];
  const { data, error } = await db.from("remake_images").select("id,frame,path,status").eq("project_id", project.id).in("id", ids);
  if (error) throw error;
  const images = (data as Pick<ImageRow, "id" | "frame" | "path" | "status">[]).filter(row => row.status === "ready" && row.path).sort((a, b) => a.frame - b.frame);
  if (!ids.length || images.length !== new Set(ids).size) throw new Refusal(400, "Valide une image repeinte pour chaque image clé.");
  const resolved = resolveRemake({ prompt: String(body.prompt ?? ""), frames: media.frames, seed: Number(body.seed ?? 0), clipPath: media.clip, painted: images.map(row => ({ path: row.path!, frame: row.frame })) }, userId);
  if (screenPrompt(String(resolved.params.prompt)).blocked) throw new Refusal(400, "Ce texte ne respecte pas les règles de contenu du site.");
  const { data: runId, error: refused } = await db.rpc("admit_viggle_remake_run", { p_user: userId, p_key: uuid(body.key), p_prompt: resolved.params.prompt, p_params: resolved.params, p_graph: resolved.graph, p_hash: resolved.hash });
  if (refused || !runId) throw new Refusal(409, refused?.message.includes("ACTIVE_JOB") ? "Un autre rendu est déjà en cours : attends qu'il se termine." : "Rendu refusé : vérifie l'autorisation et le nombre de rendus restants.");
  let dispatched = true;
  try { await dispatchRun(runId as string, REMAKE_RUNTIME); } catch { dispatched = false; }
  return NextResponse.json({ run_id: runId, dispatched }, { status: 202, headers });
}
