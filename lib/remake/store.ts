/** Projects and pictures of the Remake page. Server only: every query is limited to the signed-in administrator. */
import sharp from "sharp";
import { fromBuffer as detectFromBuffer } from "file-type";
import { dispatchTarget } from "@/lib/comfy/admin";
import { createServiceClient } from "@/lib/supabase/service";
import { REMAKE_RUNTIME, RemakeInputError, buildPaintPrompt, parseScene, type Alignment, type Keyframe, type Media, type Provider, type Scene } from "./config";
import { PaintError, downloadPainting, pollPainting, submitPainting } from "./painters";
import { describeScene } from "./scene-llm";

const BUCKET = "modeljutsu-inputs";
const STUCK_SUBMIT_MS = 4 * 60_000; // longer than the route's maxDuration
const STUCK_PAINT_MS = 40 * 60_000;
type Db = ReturnType<typeof createServiceClient>;

export type ProjectRow = { id: string; user_id: string; status: "preparing" | "ready" | "failed"; source_path: string; photo_paths: string[]; media: Media | null; scene: Scene | null; error_code: string | null; created_at: string; updated_at: string };
export type ImageRow = { id: string; project_id: string; user_id: string; frame: number; provider: Provider; status: "submitting" | "processing" | "ready" | "failed" | "uncertain"; prompt: string; source_path: string; task_id: string | null; path: string | null; alignment: Alignment | null; error_message: string | null; gpu_seconds: number | null; created_at: string; updated_at: string };

export class NotFoundError extends Error {}
const age = (iso: string) => Date.now() - Date.parse(iso);
const bucket = (db: Db) => db.storage.from(BUCKET);

export async function signedUrl(db: Db, path: string, seconds = 3600): Promise<string> {
  const { data, error } = await bucket(db).createSignedUrl(path, seconds);
  if (error || !data?.signedUrl) throw new Error("Signed address unavailable");
  return data.signedUrl;
}
async function readFile(db: Db, path: string): Promise<Buffer> {
  const { data, error } = await bucket(db).download(path);
  if (error || !data) throw new Error("File unavailable");
  return Buffer.from(await data.arrayBuffer());
}

const MEDIA_ERRORS: Record<string, string> = {
  SOURCE_VIDEO_TOO_SHORT: "La vidéo est trop courte : il faut au moins 4 secondes.",
  SOURCE_VIDEO_UNREADABLE: "Cette vidéo est illisible. Essaie un autre fichier MP4.",
  IMAGE_UNREADABLE: "Une photo est illisible. Essaie un fichier JPG ou PNG.",
  PHOTO_SIZE_NOT_SUPPORTED: "Une photo est trop petite ou trop allongée : il faut au moins 256 pixels de côté.",
};
export const mediaError = (code: string | null) => MEDIA_ERRORS[code ?? ""] ?? "La préparation a échoué. Relance-la.";

/** Closed by default: MiniMax-H3-Image has its own licence, to be confirmed by the owner before this is switched on. */
export const modalImagesEnabled = () => process.env.REMAKE_MODAL_IMAGES_ENABLED === "true";
/** Refused by the Modal app itself: nothing was started. */
class RefusedStep extends Error {}

/** One call to our Modal app. Only "paint" starts a GPU. Throws a fixed code. */
async function mediaStep<T>(step: "prepare" | "frame" | "align" | "paint" | "paint_result", body: Record<string, unknown>): Promise<T> {
  const { url, secret } = dispatchTarget(REMAKE_RUNTIME);
  if (!url || !secret || new URL(url).protocol !== "https:") throw new RefusedStep("REMAKE_NOT_CONFIGURED");
  const response = await fetch(`${url.replace(/\/+$/, "")}/media/${step}`, {
    method: "POST", headers: { "Content-Type": "application/json", "x-comfy-secret": secret }, body: JSON.stringify(body), signal: AbortSignal.timeout(150_000), redirect: "follow",
  });
  const data = await response.json().catch(() => null) as (T & { detail?: unknown }) | null;
  if (!response.ok || !data) {
    const code = typeof data?.detail === "string" ? data.detail.slice(0, 80) : "MEDIA_STEP_FAILED";
    throw [401, 404, 422].includes(response.status) ? new RefusedStep(code) : new Error(code);
  }
  return data;
}

export async function loadProject(db: Db, id: string, userId: string): Promise<ProjectRow> {
  const { data, error } = await db.from("remake_projects").select("*").eq("id", id).eq("user_id", userId).maybeSingle();
  if (error) throw error;
  if (!data) throw new NotFoundError("Projet introuvable");
  return data as ProjectRow;
}
export function readyMedia(project: ProjectRow): Media {
  if (project.status !== "ready" || !project.media) throw new RemakeInputError("La vidéo n'est pas encore préparée.");
  return project.media;
}

export async function createProject(db: Db, userId: string, input: { id: string; source: string; photos: string[] }) {
  const { error } = await db.from("remake_projects").insert({ id: input.id, user_id: userId, source_path: input.source, photo_paths: input.photos });
  if (error && (error as { code?: string }).code !== "23505") throw error;
}

export async function prepareProject(db: Db, project: ProjectRow): Promise<void> {
  const folder = `${project.user_id}/remake/${project.id}`;
  let patch: Record<string, unknown>;
  try {
    const { clip, full, sheet, photos, frames, width, height, cuts } = await mediaStep<Media>("prepare", { owner: project.user_id, folder, video: project.source_path, photos: project.photo_paths });
    patch = { status: "ready", media: { clip, full, sheet, photos, frames, width, height, cuts }, error_code: null };
  } catch (error) { patch = { status: "failed", error_code: (error instanceof Error ? error.message : "MEDIA_STEP_FAILED").slice(0, 80) }; }
  const { error } = await db.from("remake_projects").update(patch).eq("id", project.id);
  if (error) throw error;
}

/** The language gateway refuses requests of about 1 MB (413): the stored PNG photos are far heavier. */
const lightJpeg = async (data: Buffer) => ({
  data: await sharp(data).resize({ width: 1440, height: 832, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer(), mime: "image/jpeg",
});
export async function describeProject(db: Db, project: ProjectRow): Promise<Scene> {
  const media = readyMedia(project);
  const [sheet, ...photos] = await Promise.all([media.sheet, ...media.photos].map(path => readFile(db, path)));
  const scene = await describeScene(await Promise.all([sheet, ...photos].map(lightJpeg)), media.frames);
  await saveScene(db, project, scene);
  return scene;
}
export async function saveScene(db: Db, project: ProjectRow, value: unknown): Promise<Scene> {
  const scene = parseScene(value, readyMedia(project).frames);
  const { error } = await db.from("remake_projects").update({ scene }).eq("id", project.id);
  if (error) throw error;
  return scene;
}

export type Wanted = { id: string; keyframe: Keyframe };

/** Several pictures share one GPU start on our Modal app; the other providers take one picture per request. */
export async function startPaintings(db: Db, project: ProjectRow, input: { wanted: Wanted[]; provider: Provider; scene: Scene }): Promise<void> {
  const media = readyMedia(project), { provider, wanted } = input, folder = `${project.user_id}/remake/${project.id}`;
  const prompts = wanted.map(item => buildPaintPrompt(input.scene, item.keyframe, media.photos.length));
  // The free step first: nothing is asked of the provider if a frame cannot be read.
  const sources = await Promise.all(wanted.map(async ({ keyframe }) => (await mediaStep<{ path: string }>("frame", { owner: project.user_id, folder, full: media.full, frame: keyframe.frame })).path));
  const { error } = await db.from("remake_images").insert(wanted.map((item, i) => ({ id: item.id, project_id: project.id, user_id: project.user_id, frame: item.keyframe.frame, provider, prompt: prompts[i], source_path: sources[i] })));
  if ((error as { code?: string } | null)?.code === "23505") return; // The same press sent twice.
  if (error) throw error;
  let patch: Record<string, unknown>;
  try {
    let task: string;
    if (provider === "modal") {
      const pictures = wanted.map((item, i) => ({ id: item.id, source: sources[i], prompt: prompts[i], seed: parseInt(item.id.slice(0, 8), 16) }));
      ({ task_id: task } = await mediaStep<{ task_id: string }>("paint", { owner: project.user_id, folder, photos: media.photos, width: media.width, height: media.height, pictures }));
      if (typeof task !== "string" || !task) throw new Error("No task");
    } else {
      if (wanted.length !== 1) throw new PaintError("Une seule image par demande avec ce fournisseur.", "no");
      const images = await Promise.all([sources[0], ...media.photos].map(async path => ({ png: await readFile(db, path), url: await signedUrl(db, path) })));
      task = await submitPainting(provider, { id: wanted[0].id, prompt: prompts[0], width: media.width * 2, height: media.height * 2, images });
    }
    patch = { status: "processing", task_id: task };
  } catch (e) {
    patch = e instanceof PaintError ? { status: e.sent === "no" ? "failed" : "uncertain", error_message: e.message }
      : e instanceof RefusedStep ? { status: "failed", error_message: "La demande a été refusée avant tout calcul. Rien n'a été dépensé." }
      : { status: "uncertain", error_message: "Envoi interrompu : l'image a peut-être été comptée." };
  }
  const { error: saveError } = await db.from("remake_images").update(patch).in("id", wanted.map(item => item.id)).eq("status", "submitting");
  if (saveError) { console.error("remake_picture_sent_not_saved", wanted[0].id, patch.task_id); throw saveError; }
}

type ModalResult = { status: "processing" } | { status: "ready"; pictures: Record<string, { path: string; alignment: Alignment }>; seconds: number } | { status: "failed"; error: string; seconds: number };
const MODAL_ERRORS: Record<string, string> = {
  GPU_START_TIMEOUT: "Aucun GPU libre chez Modal pour le moment. Rien n'a été dépensé : réessaie plus tard.",
  GPU_EXECUTION_TIMEOUT: "La retouche a dépassé la limite de 10 minutes et a été arrêtée.",
};

/** Moves one picture forward: finished pictures are copied here and put back on the background of the source. */
export async function refreshImage(db: Db, row: ImageRow): Promise<void> {
  const mark = async (patch: Record<string, unknown>) => {
    const { error } = await db.from("remake_images").update(patch).eq("id", row.id).eq("status", row.status);
    if (error) throw error;
  };
  if (row.status === "submitting" && age(row.updated_at) > STUCK_SUBMIT_MS) return mark({ status: "uncertain", error_message: "Envoi interrompu : l'image a peut-être été comptée." });
  if (row.status !== "processing" || !row.task_id) return;
  try {
    if (row.provider === "modal") {
      const result = await mediaStep<ModalResult>("paint_result", { task_id: row.task_id });
      if (result.status !== "processing") {
        const { count, error } = await db.from("remake_images").select("id", { count: "exact", head: true }).eq("project_id", row.project_id).eq("task_id", row.task_id);
        if (error) throw error;
        const gpu_seconds = Number(result.seconds) / Math.max(1, count ?? 1);
        const picture = result.status === "ready" ? result.pictures[row.id] : undefined;
        return await mark(picture ? { status: "ready", path: picture.path, alignment: picture.alignment, gpu_seconds }
          : { status: "failed", gpu_seconds, error_message: MODAL_ERRORS[result.status === "failed" ? result.error : ""] ?? "La retouche sur Modal a échoué. Réessaie, ou choisis un autre outil." });
      }
    } else {
      const state = await pollPainting(row.provider, row.task_id);
      if (state.status === "failed") return await mark({ status: "failed", error_message: state.error });
      if (state.status === "ready") {
        const data = await downloadPainting(state.url), type = await detectFromBuffer(data);
        if (!type || !["image/png", "image/jpeg", "image/webp"].includes(type.mime)) return await mark({ status: "failed", error_message: "Le fournisseur n'a pas renvoyé une image." });
        const folder = `${row.user_id}/remake/${row.project_id}`, raw = `${folder}/raw_${row.id}.${type.ext}`;
        const { error } = await bucket(db).upload(raw, data, { contentType: type.mime, upsert: true });
        if (error) throw new Error("Upload failed");
        const { path, alignment } = await mediaStep<{ path: string; alignment: Alignment }>("align", { owner: row.user_id, folder, source: row.source_path, painted: raw, name: `painted_${row.id}` });
        return await mark({ status: "ready", path, alignment });
      }
    }
  } catch (error) { console.error("remake_picture_poll_failed", row.id, error instanceof Error ? error.message.slice(0, 120) : ""); }
  if (age(row.created_at) > STUCK_PAINT_MS) await mark({ status: "uncertain", error_message: "Pas de résultat après 40 minutes : vérifie chez le fournisseur." });
}

export async function projectView(db: Db, project: ProjectRow) {
  const { data, error } = await db.from("remake_images").select("*").eq("project_id", project.id).order("created_at", { ascending: false }).limit(40);
  if (error) throw error;
  const link = (path: string) => signedUrl(db, path);
  const media = project.media && {
    frames: project.media.frames, width: project.media.width, height: project.media.height, cuts: project.media.cuts,
    clip_url: await link(project.media.clip), photo_urls: await Promise.all(project.media.photos.map(link)),
  };
  const images = await Promise.all((data as ImageRow[]).map(async row => ({
    id: row.id, frame: row.frame, provider: row.provider, status: row.status, alignment: row.alignment, error: row.error_message, created_at: row.created_at,
    url: row.path ? await link(row.path) : null,
  })));
  const stuck = project.status === "preparing" && age(project.updated_at) > STUCK_SUBMIT_MS;
  return {
    id: project.id, status: stuck ? "failed" as const : project.status, error: stuck || project.status === "failed" ? mediaError(project.error_code) : null,
    created_at: project.created_at, media, scene: project.scene, images,
  };
}
export type ProjectView = Awaited<ReturnType<typeof projectView>>;
