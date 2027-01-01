import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadAndUploadToR2 } from "@/lib/r2";
import { triggerAssemblePodcastMultishot } from "@/lib/modal-client";
import { HappyWanSubmitError, happyWanProvider, pollHappyWan, submitHappyWan, type HappyWanProvider } from "@/lib/happywan-client";
import { metasoBalance, metasoSecondPrice } from "@/lib/happywan-metaso";
import { looksLikeImage, muapiKeyIsTest } from "@/lib/happywan-muapi";
import { usd } from "@/lib/renders";
import { passVideo } from "@/lib/video-sound";
import { mp3DurationSeconds } from "@/lib/podcast/mp3-duration";
import {
  BLOCK_CHOICES,
  DEFAULT_BLOCK_SECONDS,
  DEFAULT_CENTS_PER_SECOND,
  DEFAULT_MAX_CENTS_PER_RUN,
  MultishotPlanError,
  buildBlockPrompt,
  cleanLineText,
  costCents,
  estimateSeconds,
  layoutBlock,
  pickVoiceSample,
  planBlocks,
  planSeconds,
  type DialogueLine,
  type PromptCast,
  type Shot,
  type SpeakerRole,
} from "@/lib/podcast/multishot";

/**
 * /api/admin/podcast-multishot — HappyWan podcast, admin only, off by default.
 *
 * Spending rules:
 *  - nothing is sent unless the admin confirms the exact price the server quotes;
 *  - `start` sends the FIRST block only; `continue` sends the rest once it is ready;
 *  - a block is claimed in the database before it is sent, so it is sent once;
 *  - an unclear answer keeps the money counted and is never resent automatically;
 *  - the provider is chosen before the start and kept for the whole run; if Metaso raises its price meanwhile,
 *    nothing more is sent;
 *  - the text of a block can be changed until it is sent (or before a redo): the
 *    new duration and price are computed and shown before any payment.
 */
export const maxDuration = 180; // Metaso fetches the files before it answers, up to 80 s with its retry

const RUNS = "podcast_multishot_runs";
const BLOCKS = "podcast_multishot_blocks";
const SUBMIT_BUDGET_MS = 30_000;
const STUCK_SUBMIT_MS = 4 * 60_000; // longer than maxDuration
const STUCK_ASSEMBLY_MS = 30 * 60_000;
const MAX_LINES = 120;

type Service = ReturnType<typeof createServiceClient>;

/** One line as stored with the run, so a block can be rewritten without the podcast. */
interface StoredLine {
  id: string;
  role: SpeakerRole;
  shot: Shot;
  text: string;
  seconds: number;
}

interface RunInputs {
  /** Absent on runs started before the choice existed: those keep the provider set on the server. */
  provider?: HappyWanProvider;
  /** Price of one second in cents, not rounded. The column holds whole cents only. */
  cents_per_second?: number;
  imageUrls: string[];
  audioUrls: string[];
  /** Absent on runs started before text editing existed: those stay read-only. */
  cast?: PromptCast;
  /** text_changed: the text was edited after this block's video was made, so the video is out of date. */
  plan?: { index: number; lines: StoredLine[]; text_changed?: boolean }[];
}

interface RunRow {
  id: string;
  podcast_id: string;
  user_id: string;
  status: "active" | "assembling" | "done" | "failed" | "cancelled";
  aspect_ratio: "16:9" | "9:16";
  inputs: RunInputs;
  cents_per_second: number;
  max_cents: number;
  reserved_cents: number;
  final_url: string | null;
  error_message: string | null;
  updated_at: string;
}

interface BlockRow {
  id: string;
  run_id: string;
  block_index: number;
  seconds: number;
  prompt: string;
  status: "planned" | "submitting" | "processing" | "ready" | "failed" | "uncertain";
  attempt: number;
  status_url: string | null;
  response_url: string | null;
  video_url: string | null;
  error_message: string | null;
  updated_at: string;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const enabled = () => process.env.PODCAST_HAPPYWAN_ENABLED === "true";

function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}
const centsPerSecond = () => positiveInt(process.env.HAPPYWAN_CENTS_PER_SECOND, DEFAULT_CENTS_PER_SECOND);
const providerOf = (run: RunRow) => run.inputs.provider ?? happyWanProvider();
const rateOf = (run: RunRow) => run.inputs.cents_per_second ?? run.cents_per_second;
const maxCents = () => positiveInt(process.env.HAPPYWAN_MAX_CENTS_PER_RUN, DEFAULT_MAX_CENTS_PER_RUN);

function httpsUrl(value: unknown, label: string): string {
  if (typeof value === "string" && value.length <= 1000) {
    try {
      const url = new URL(value.trim());
      if (url.protocol === "https:") return url.href;
    } catch { /* falls through */ }
  }
  throw new HttpError(400, `${label} : il faut une adresse d'image en https://.`);
}

const shortText = (value: unknown, max = 160) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  if (!enabled()) return NextResponse.json({ enabled: false, podcasts: [] });
  try {
    const service = createServiceClient();
    const runId = new URL(request.url).searchParams.get("run_id");
    const sound = new URL(request.url).searchParams.get("sound");
    if (runId && sound) {
      const run = await loadRun(service, runId, auth.user.id);
      const url = sound === "final" ? run.final_url : (await loadBlocks(service, run.id)).find((b) => String(b.block_index) === sound)?.video_url;
      if (!url) throw new HttpError(404, "Cette vidéo n'existe pas encore.");
      return await passVideo(url);
    }
    if (runId) return NextResponse.json(await snapshot(service, await loadRun(service, runId, auth.user.id)));

    const { data: podcasts, error } = await service
      .from("podcasts").select("id,title,language,aspect_ratio,created_at")
      .eq("user_id", auth.user.id).neq("status", "archived")
      .order("created_at", { ascending: false }).limit(30);
    if (error) throw error;
    const { data: runs, error: runsError } = await service
      .from(RUNS).select("id,podcast_id,status,reserved_cents,final_url,created_at").eq("user_id", auth.user.id)
      .order("created_at", { ascending: false }).limit(30);
    if (runsError) throw runsError;
    const other = happyWanProvider();
    const otherWarning = other === "muapi" && (await muapiKeyIsTest()) === true
      ? "MUAPI_API_KEY est une clé de TEST MuAPI : elle renvoie une fausse image au lieu d'une vidéo. Mettez la vraie clé dans Vercel et redéployez. Rien ne sera envoyé d'ici là."
      : null;
    return NextResponse.json({ 
      enabled: true, providers: ["metaso", other],
      provider_warnings: { metaso: process.env.METASO_API_KEY ? null : "METASO_API_KEY manque dans Vercel : le prix de Metaso s'affiche, mais rien ne peut être envoyé.", [other]: otherWarning },
      podcasts: podcasts ?? [], runs: runs ?? [], max_cents: maxCents() });
  } catch (e) { return failure(e); }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  if (!enabled()) return NextResponse.json({ error: "Le podcast multi-plans est désactivé." }, { status: 404 });
  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const service = createServiceClient();
    const userId = auth.user.id;
    if (body.action === "quote") {
      const plan = await buildPlan(service, body, userId);
      return NextResponse.json(publicPlan(plan));
    }
    if (body.action === "start") return NextResponse.json(await start(service, body, userId), { status: 202 });

    const run = await loadRun(service, body.run_id, userId);
    switch (body.action) {
      case "continue": await continueRun(service, run, body.confirm_cents, body.only_next === true); break;
      case "edit_block": await editBlock(service, run, body); break;
      case "poll": await poll(service, run); break;
      case "redo": await redo(service, run, body); break;
      case "assemble": await assemble(service, run); break;
      case "cancel": await cancel(service, run); break;
      default: throw new HttpError(400, "Action inconnue.");
    }
    return NextResponse.json(await snapshot(service, await loadRun(service, run.id, userId)));
  } catch (e) { return failure(e); }
}

function failure(e: unknown) {
  if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof MultishotPlanError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error("[podcast-multishot]", e);
  return NextResponse.json({ error: "Erreur interne du serveur." }, { status: 500 });
}

// ── Provider and price ──────────────────────────────────────────────────────

function readProvider(value: unknown): HappyWanProvider {
  const provider = value ?? "metaso";
  if (provider !== "metaso" && provider !== happyWanProvider()) throw new HttpError(400, "Fournisseur inconnu.");
  return provider as HappyWanProvider;
}

/** Price of one second. `credits`: what Metaso really debits; its cents are only their value. */
async function secondPrice(provider: HappyWanProvider): Promise<{ cents: number; credits?: number }> {
  if (provider !== "metaso") return { cents: centsPerSecond() };
  try { return await metasoSecondPrice(); } catch (e) {
    console.warn("[podcast-multishot] price", e);
    throw new HttpError(502, "Le prix de Metaso est indisponible pour le moment. Rien n'a été envoyé.");
  }
}

/** A run keeps the price it was started at: a dearer provider stops it instead of costing more than shown. */
async function mustCostTheSame(run: RunRow) {
  if (providerOf(run) !== "metaso") return;
  if ((await secondPrice("metaso")).cents > rateOf(run) + 1e-6) {
    throw new HttpError(409, "Metaso a augmenté son prix depuis ce lancement. Rien n'a été envoyé : fermez ce lancement et demandez un nouveau prix.");
  }
}

// ── Plan ────────────────────────────────────────────────────────────────────

async function buildPlan(service: Service, body: Record<string, unknown>, userId: string) {
  const provider = readProvider(body.provider);
  const images = [
    httpsUrl(body.wide_url, "Plan large"),
    httpsUrl(body.host_url, "Gros plan de gauche"),
    httpsUrl(body.guest_url, "Gros plan de droite"),
  ];
  const blockSeconds = (BLOCK_CHOICES as readonly number[]).includes(Number(body.block_seconds))
    ? Number(body.block_seconds) : DEFAULT_BLOCK_SECONDS;

  const { data: podcast, error: podcastError } = await service
    .from("podcasts").select("id,user_id,language,aspect_ratio").eq("id", String(body.podcast_id ?? "")).maybeSingle();
  if (podcastError) throw podcastError;
  if (!podcast || podcast.user_id !== userId) throw new HttpError(404, "Podcast introuvable.");

  const [{ data: speakers, error: speakersError }, { data: segments, error: segmentsError }] = await Promise.all([
    service.from("podcast_speakers").select("id,role,name").eq("podcast_id", podcast.id),
    service.from("podcast_segments").select("id,speaker_id,text,audio_url,status").eq("podcast_id", podcast.id).order("order_index"),
  ]);
  if (speakersError) throw speakersError;
  if (segmentsError) throw segmentsError;
  const rows = segments ?? [];
  if (rows.length === 0) throw new HttpError(400, "Ce podcast n'a pas encore de dialogue.");
  if (rows.length > MAX_LINES) throw new HttpError(400, `Trop de répliques (${MAX_LINES} au maximum).`);
  if (rows.some((s) => s.status !== "ready" || !s.audio_url)) {
    throw new HttpError(400, "Générez d'abord la voix de chaque réplique.");
  }
  const byId = new Map((speakers ?? []).map((s) => [s.id as string, s]));
  const overrides = (body.line_texts && typeof body.line_texts === "object" ? body.line_texts : {}) as Record<string, unknown>;
  const host = (speakers ?? []).find((s) => s.role === "host");
  const guest = (speakers ?? []).find((s) => s.role === "guest");
  if (!host || !guest) throw new HttpError(400, "Ce podcast doit avoir un animateur et un invité.");

  const durations = await inBatches(rows, 8, (s) => audioSeconds(s.audio_url as string));
  // The recordings as they are: voice samples and speaking pace come from here.
  const measuredLines: DialogueLine[] = rows.map((s, i) => {
    const seconds = durations[i];
    if (!seconds) throw new HttpError(400, `Le son de la réplique ${i + 1} est illisible. Générez-le à nouveau.`);
    return { id: s.id as string, role: byId.get(s.speaker_id)?.role as SpeakerRole, text: s.text as string, seconds, audioUrl: s.audio_url as string };
  });
  // Lines edited before the start keep the pace of their recorded voice.
  const lines = measuredLines.map((measured, i) => {
    if (!Object.hasOwn(overrides, measured.id)) return measured;
    const text = cleanLineText(overrides[measured.id], `Réplique ${i + 1}`);
    return { ...measured, text, seconds: estimateSeconds(measured, text) };
  });

  const blocks = planBlocks(lines, blockSeconds);
  const price = await secondPrice(provider);
  const rate = price.cents;
  const totalSeconds = planSeconds(blocks);
  const credits = price.credits === undefined ? undefined : Math.ceil(price.credits * totalSeconds);
  const cast: PromptCast = {
    language: podcast.language as string,
    hostName: shortText(body.host_name, 40) || (host.name as string),
    guestName: shortText(body.guest_name, 40) || (guest.name as string),
    hostLook: shortText(body.host_look),
    guestLook: shortText(body.guest_look),
  };
  const warnings: string[] = [];
  if (credits !== undefined) {
    const left = await metasoBalance(); // only advice: a refusal costs nothing
    if (left !== null && left < credits) warnings.push(`Il ne reste que ${Math.floor(left)} crédits chez Metaso pour ${credits} nécessaires : rechargez d'abord, sinon un bloc sera refusé.`);
  }
  if (!cast.hostLook || !cast.guestLook) {
    warnings.push("Décrivez les deux personnes en quelques mots, en anglais (par exemple « man, navy turtleneck ») : sinon le modèle peut donner une réplique à la mauvaise voix.");
  }
  if (/^(host|guest)$/i.test(cast.hostName) || /^(host|guest)$/i.test(cast.guestName)) {
    warnings.push("Les personnes s'appellent « Host » et « Guest » : de vrais prénoms aident le modèle à garder chaque voix avec son visage.");
  }
  return {
    podcastId: podcast.id as string,
    aspectRatio: podcast.aspect_ratio as "16:9" | "9:16",
    inputs: {
      provider,
      cents_per_second: rate,
      imageUrls: images,
      // Picked on measured durations: an edited line still has its original recording.
      audioUrls: [pickVoiceSample(measuredLines, "host").audioUrl, pickVoiceSample(measuredLines, "guest").audioUrl],
      cast,
      plan: blocks.map((b) => ({ index: b.index, lines: b.lines.map(storedLine) })),
    } satisfies RunInputs,
    warnings,
    rate,
    totalSeconds,
    credits,
    totalCents: blocks.reduce((sum, b) => sum + costCents(b.seconds, rate), 0),
    blocks: blocks.map((b) => ({ ...b, prompt: buildBlockPrompt(b, cast) })),
  };
}

type Plan = Awaited<ReturnType<typeof buildPlan>>;

function publicPlan(plan: Plan) {
  return {
    total_seconds: plan.totalSeconds,
    total_cents: plan.totalCents,
    provider: plan.inputs.provider,
    credits: plan.credits,
    max_cents: maxCents(),
    within_cap: plan.totalCents <= maxCents(),
    warnings: plan.warnings,
    host_name: plan.inputs.cast.hostName,
    guest_name: plan.inputs.cast.guestName,
    blocks: plan.blocks.map((b) => ({
      index: b.index, seconds: b.seconds, cents: costCents(b.seconds, plan.rate), prompt: b.prompt,
      lines: b.lines.map((l) => ({ id: l.id, role: l.role, shot: l.shot, text: l.text, from: l.start, to: l.end })),
    })),
  };
}

const storedLine = (l: StoredLine): StoredLine => ({ id: l.id, role: l.role, shot: l.shot, text: l.text, seconds: l.seconds });

async function audioSeconds(url: string): Promise<number | null> {
  const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) return null;
  return mp3DurationSeconds(new Uint8Array(await res.arrayBuffer()));
}

async function inBatches<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  return out;
}

// ── Actions ─────────────────────────────────────────────────────────────────

async function start(service: Service, body: Record<string, unknown>, userId: string) {
  const plan = await buildPlan(service, body, userId);
  const cap = maxCents();
  if (plan.totalCents > cap) {
    throw new HttpError(400, `Ce podcast coûte ${usd(plan.totalCents)}, au-dessus du plafond de ${usd(cap)}.`);
  }
  if (body.confirm_cents !== plan.totalCents) {
    throw new HttpError(409, `Le prix est de ${usd(plan.totalCents)}. Confirmez ce montant pour lancer.`);
  }
  const { data: run, error } = await service.from(RUNS).insert({
    podcast_id: plan.podcastId, user_id: userId, aspect_ratio: plan.aspectRatio, inputs: plan.inputs,
    cents_per_second: Math.ceil(plan.rate), max_cents: cap,
  }).select("*").single();
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new HttpError(409, "Ce podcast a déjà un lancement ouvert.");
    throw error;
  }
  const { error: blocksError } = await service.from(BLOCKS).insert(
    plan.blocks.map((b) => ({ run_id: run.id, block_index: b.index, seconds: b.seconds, prompt: b.prompt })),
  );
  if (blocksError) {
    await service.from(RUNS).update({ status: "cancelled", error_message: "Le plan n'a pas pu être enregistré" }).eq("id", run.id);
    throw blocksError;
  }
  const blocks = await loadBlocks(service, run.id);
  await sendBlock(service, run as RunRow, blocks[0]);
  return snapshot(service, await loadRun(service, run.id, userId));
}

async function continueRun(service: Service, run: RunRow, confirm: unknown, onlyNext: boolean) {
  mustBeActive(run);
  const blocks = await loadBlocks(service, run.id);
  if (blocks[0]?.status !== "ready") throw new HttpError(409, "Regardez le premier bloc avant d'envoyer les autres.");
  // Blocks whose text was edited after their video come first: they are redone with the new text.
  const planned = [...blocks.filter((b) => b.status === "ready" && textChanged(run, b.block_index)), ...blocks.filter((b) => b.status === "planned")]
    .slice(0, onlyNext ? 1 : undefined);
  if (planned.length === 0) throw new HttpError(409, "Tous les blocs ont déjà été envoyés.");
  const cents = planned.reduce((sum, b) => sum + costCents(b.seconds, rateOf(run)), 0);
  if (confirm !== cents) throw new HttpError(409, `Le prix est de ${usd(cents)}. Confirmez ce montant pour continuer.`);
  await mustCostTheSame(run);
  const deadline = Date.now() + SUBMIT_BUDGET_MS;
  for (const block of planned) {
    if (Date.now() > deadline) return; // the remaining blocks stay "planned": press again
    const outcome = await sendBlock(service, run, block);
    if (outcome !== "sent") return; // one refusal or doubt stops the spending
  }
}

async function redo(service: Service, run: RunRow, body: Record<string, unknown>) {
  mustBeActive(run);
  const block = (await loadBlocks(service, run.id)).find((b) => b.block_index === body.block_index);
  if (!block) throw new HttpError(404, "Bloc introuvable.");
  if (!["ready", "failed", "uncertain"].includes(block.status)) throw new HttpError(409, "Ce bloc n'est pas terminé.");
  if (block.status === "uncertain" && body.checked_with_provider !== true) {
    throw new HttpError(409, "Ce bloc a peut-être déjà été facturé : regardez d'abord le tableau de bord du fournisseur.");
  }
  const cents = costCents(block.seconds, rateOf(run));
  if (body.confirm_cents !== cents) throw new HttpError(409, `Le prix est de ${usd(cents)}. Confirmez ce montant pour le refaire.`);
  await mustCostTheSame(run);
  await sendBlock(service, run, block);
}

/** Claim, reserve, send. In this order: a crash in the middle can only over-count the money. */
async function sendBlock(service: Service, run: RunRow, block: BlockRow): Promise<"sent" | "stopped"> {
  const attempt = block.attempt + 1;
  const { data: claimed, error: claimError } = await service.from(BLOCKS)
    .update({ status: "submitting", attempt, error_message: null, request_id: null, status_url: null, response_url: null })
    .eq("id", block.id).eq("status", block.status).eq("attempt", block.attempt)
    .select("id").maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) throw new HttpError(409, "Ce bloc vient d'être envoyé par une autre demande.");

  const mark = async (patch: Record<string, unknown>) => {
    const { error } = await service.from(BLOCKS).update(patch).eq("id", block.id).eq("attempt", attempt);
    if (error) throw error;
  };
  const cents = costCents(block.seconds, rateOf(run));
  if (!(await moveReserved(service, run.id, cents))) {
    await mark({ status: block.status, error_message: block.error_message });
    throw new HttpError(409, `Plafond atteint : ${usd(run.max_cents)} pour ce lancement.`);
  }
  try {
    const task = await submitHappyWan({
      prompt: block.prompt, imageUrls: run.inputs.imageUrls, audioUrls: run.inputs.audioUrls,
      seconds: block.seconds, aspectRatio: run.aspect_ratio,
    }, providerOf(run), `${block.id}-${attempt}`);
    await mark({ status: "processing", request_id: task.requestId, status_url: task.statusUrl, response_url: task.responseUrl });
    await clearTextChanged(service, run.id, block.block_index);
    return "sent";
  } catch (e) {
    const refused = e instanceof HappyWanSubmitError && e.charged === "no";
    await mark({
      // A refused redo leaves the previous, already paid video in place.
      status: !refused ? "uncertain" : block.status === "ready" ? "ready" : "failed",
      error_message: (e instanceof Error ? e.message : String(e)).slice(0, 500),
    });
    if (refused) await moveReserved(service, run.id, -cents);
    else await clearTextChanged(service, run.id, block.block_index);
    return "stopped";
  }
}

/** Optimistic lock: the row is only written if nobody changed the amount meanwhile. */
async function moveReserved(service: Service, runId: string, delta: number): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data: run, error } = await service.from(RUNS).select("reserved_cents,max_cents").eq("id", runId).single();
    if (error) throw error;
    const next = Math.max(0, run.reserved_cents + delta);
    if (delta > 0 && next > run.max_cents) return false;
    const { data: saved, error: saveError } = await service.from(RUNS).update({ reserved_cents: next })
      .eq("id", runId).eq("reserved_cents", run.reserved_cents).select("id").maybeSingle();
    if (saveError) throw saveError;
    if (saved) return true;
  }
  throw new Error("Could not update the reserved amount");
}

/**
 * New text for the lines of one block that is not being generated. Nothing is
 * sent and nothing is paid: the next send (or redo) uses the new prompt, at the
 * price shown on the page, which follows the new duration.
 */
async function editBlock(service: Service, run: RunRow, body: Record<string, unknown>) {
  mustBeActive(run);
  const { cast, plan } = run.inputs;
  const stored = plan?.find((b) => b.index === body.block_index);
  if (!cast || !stored) throw new HttpError(409, "Ce lancement date d'avant la modification des textes.");
  const block = (await loadBlocks(service, run.id)).find((b) => b.block_index === body.block_index);
  if (!block) throw new HttpError(404, "Bloc introuvable.");
  if (!["planned", "failed", "ready"].includes(block.status)) {
    throw new HttpError(409, "Ce bloc est en cours de création, ou peut-être facturé : son texte ne peut pas changer maintenant.");
  }
  const texts = Array.isArray(body.texts) ? body.texts : [];
  if (texts.length !== stored.lines.length) throw new HttpError(400, "Il faut un texte par réplique.");

  const lines = stored.lines.map((line, i) => {
    const text = cleanLineText(texts[i], `Réplique ${i + 1}`);
    return { ...line, text, seconds: estimateSeconds(line, text), audioUrl: "" };
  });
  const layout = layoutBlock(stored.index, lines);
  const { data: saved, error } = await service.from(BLOCKS)
    .update({ seconds: layout.seconds, prompt: buildBlockPrompt(layout, cast) })
    .eq("id", block.id).eq("status", block.status).eq("attempt", block.attempt)
    .select("id").maybeSingle();
  if (error) throw error;
  if (!saved) throw new HttpError(409, "Ce bloc vient de changer : rechargez la page et réessayez.");
  const nextPlan = plan!.map((b) => (b.index === stored.index
    ? { index: b.index, lines: lines.map(storedLine), text_changed: block.status === "ready" }
    : b));
  const { error: runError } = await service.from(RUNS).update({ inputs: { ...run.inputs, plan: nextPlan } }).eq("id", run.id);
  if (runError) throw runError;
}

const textChanged = (run: RunRow, index: number) => !!run.inputs.plan?.find((p) => p.index === index)?.text_changed;

/** The block has been sent again with its current text: its next video matches it. */
async function clearTextChanged(service: Service, runId: string, index: number) {
  const { data, error } = await service.from(RUNS).select("inputs").eq("id", runId).single();
  if (error) throw error;
  const inputs = data.inputs as RunInputs;
  if (!inputs.plan?.some((p) => p.index === index && p.text_changed)) return;
  const plan = inputs.plan.map((p) => (p.index === index ? { ...p, text_changed: false } : p));
  const { error: saveError } = await service.from(RUNS).update({ inputs: { ...inputs, plan } }).eq("id", runId);
  if (saveError) throw saveError;
}

async function poll(service: Service, run: RunRow) {
  if (run.status !== "active") return;
  const blocks = await loadBlocks(service, run.id);
  let downloads = 0;
  for (const block of blocks) {
    const mark = (patch: Record<string, unknown>) =>
      service.from(BLOCKS).update(patch).eq("id", block.id).eq("attempt", block.attempt).eq("status", block.status);
    if (block.status === "submitting" && age(block.updated_at) > STUCK_SUBMIT_MS) {
      await mark({ status: "uncertain", error_message: "Interrompu pendant l'envoi : il a peut-être été facturé." });
    }
    if (block.status !== "processing" || downloads >= 2) continue;
    try {
      const result = await pollHappyWan({ statusUrl: block.status_url ?? "", responseUrl: block.response_url ?? "" });
      if (result.status === "ready" && looksLikeImage(result.videoUrl)) {
        await mark({ status: "failed", error_message: "Le fournisseur a renvoyé une image, pas une vidéo." });
        continue;
      }
      if (result.status === "failed") await mark({ status: "failed", error_message: result.error });
      if (result.status === "ready") {
        downloads += 1;
        const key = `podcast/multishot/${run.id}/${block.block_index}-${block.attempt}.mp4`;
        await mark({ status: "ready", video_url: await downloadAndUploadToR2(result.videoUrl, key), error_message: null });
        const cents = costCents(block.seconds, rateOf(run));
        if (result.billedCents !== undefined && result.billedCents > cents) {
          await service.from(BLOCKS).update({ error_message: `Confirmé à ${usd(cents)}, facturé ${usd(result.billedCents)} par le fournisseur.` })
            .eq("id", block.id).eq("attempt", block.attempt).eq("status", "ready");
        }
      }
    } catch (e) {
      console.warn("[podcast-multishot] poll", block.id, e); // stays "processing", retried at the next poll
    }
  }
}

async function assemble(service: Service, run: RunRow) {
  const stuck = run.status === "assembling" && age(run.updated_at) > STUCK_ASSEMBLY_MS;
  const blocks = await loadBlocks(service, run.id);
  const again = finalOutdated(run, blocks);
  if (run.status !== "active" && run.status !== "failed" && !stuck && !again) throw new HttpError(409, "Ce lancement ne peut pas être monté.");
  if (blocks.length === 0 || blocks.some((b) => b.status !== "ready")) throw new HttpError(409, "Tous les blocs doivent d'abord être prêts.");
  const { data: saving, error: savingError } = await service.from("voice_fixes").select("id").eq("run_id", run.id).in("status", ["save_waiting", "saving"]);
  if (savingError) throw savingError;
  if (saving?.length) throw new HttpError(409, "Une voix corrigée est en cours d'enregistrement : attendez qu'elle soit en place.");
  const { data: claimed, error } = await service.from(RUNS).update({ status: "assembling", error_message: null })
    .eq("id", run.id).eq("status", run.status).eq("updated_at", run.updated_at).select("id").maybeSingle();
  if ((error as { code?: string } | null)?.code === "23505") throw new HttpError(409, "Ce podcast a un autre lancement ouvert : fermez-le avant de refaire ce montage.");
  if (error) throw error;
  if (!claimed) throw new HttpError(409, "Le montage est déjà en cours.");
  try {
    await triggerAssemblePodcastMultishot(run.id);
  } catch (e) {
    await service.from(RUNS).update({ status: again ? "done" : "active", error_message: "Le montage n'a pas pu démarrer" })
      .eq("id", run.id).eq("status", "assembling");
    console.error("[podcast-multishot] assemble", e);
    throw new HttpError(502, "Le montage n'a pas pu démarrer.");
  }
}

/** A voice corrected after the final video was made: joining the blocks again is free. */
const finalOutdated = (run: RunRow, blocks: BlockRow[]) =>
  run.status === "done" && blocks.some((b) => b.status === "ready" && Date.parse(b.updated_at) > Date.parse(run.updated_at));

async function cancel(service: Service, run: RunRow) {
  if (run.status !== "active" && run.status !== "failed") throw new HttpError(409, "Ce lancement est déjà fermé.");
  const blocks = await loadBlocks(service, run.id);
  if (blocks.some((b) => b.status === "processing" || b.status === "submitting")) {
    throw new HttpError(409, "Un bloc est en cours de création : attendez qu'il se termine.");
  }
  const { error } = await service.from(RUNS).update({ status: "cancelled" }).eq("id", run.id).eq("status", run.status);
  if (error) throw error;
}

// ── Reads ───────────────────────────────────────────────────────────────────

async function loadRun(service: Service, id: unknown, userId: string): Promise<RunRow> {
  const { data, error } = await service.from(RUNS).select("*").eq("id", String(id ?? "")).maybeSingle();
  if (error) throw error;
  if (!data || data.user_id !== userId) throw new HttpError(404, "Lancement introuvable.");
  return data as RunRow;
}

async function loadBlocks(service: Service, runId: string): Promise<BlockRow[]> {
  const { data, error } = await service.from(BLOCKS).select("*").eq("run_id", runId).order("block_index");
  if (error) throw error;
  return (data ?? []) as BlockRow[];
}

async function snapshot(service: Service, run: RunRow) {
  const blocks = await loadBlocks(service, run.id);
  return {
    run: {
      id: run.id, podcast_id: run.podcast_id, status: run.status, reserved_cents: run.reserved_cents,
      provider: providerOf(run), max_cents: run.max_cents, final_url: run.final_url, error: run.error_message,
      final_outdated: finalOutdated(run, blocks),
    },
    blocks: blocks.map((b) => {
      const stored = run.inputs.plan?.find((p) => p.index === b.block_index)?.lines;
      const lines = stored && layoutBlock(b.block_index, stored.map((l) => ({ ...l, audioUrl: "" }))).lines;
      return {
        index: b.block_index, seconds: b.seconds, cents: costCents(b.seconds, rateOf(run)),
        status: b.status, video_url: b.status === "ready" ? b.video_url : null, error: b.error_message,
        updated_at: b.updated_at,
        lines: lines?.map((l) => ({ role: l.role, shot: l.shot, text: l.text, from: l.start, to: l.end })) ?? null,
        text_changed: b.status === "ready" && textChanged(run, b.block_index),
        editable: !!lines && !!run.inputs.cast && run.status === "active" && ["planned", "failed", "ready"].includes(b.status),
      };
    }),
    host_name: run.inputs.cast?.hostName ?? null,
    guest_name: run.inputs.cast?.guestName ?? null,
  };
}

function mustBeActive(run: RunRow) {
  if (run.status !== "active") throw new HttpError(409, "Ce lancement est fermé.");
}
const age = (iso: string) => Date.now() - new Date(iso).getTime();
