import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadAndUploadToR2 } from "@/lib/r2";
import { triggerAssemblePodcastMultishot } from "@/lib/modal-client";
import { HappyWanSubmitError, happyWanProvider, pollHappyWan, submitHappyWan } from "@/lib/happywan-client";
import { looksLikeImage, muapiKeyIsTest } from "@/lib/happywan-muapi";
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
 *  - the text of a block can be changed until it is sent (or before a redo): the
 *    new duration and price are computed and shown before any payment.
 */
export const maxDuration = 60;

const RUNS = "podcast_multishot_runs";
const BLOCKS = "podcast_multishot_blocks";
const SUBMIT_BUDGET_MS = 30_000;
const STUCK_SUBMIT_MS = 2 * 60_000;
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
const maxCents = () => positiveInt(process.env.HAPPYWAN_MAX_CENTS_PER_RUN, DEFAULT_MAX_CENTS_PER_RUN);

function httpsUrl(value: unknown, label: string): string {
  if (typeof value === "string" && value.length <= 1000) {
    try {
      const url = new URL(value.trim());
      if (url.protocol === "https:") return url.href;
    } catch { /* falls through */ }
  }
  throw new HttpError(400, `${label}: an https:// image address is required.`);
}

const shortText = (value: unknown, max = 160) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  if (!enabled()) return NextResponse.json({ enabled: false, podcasts: [] });
  try {
    const service = createServiceClient();
    const runId = new URL(request.url).searchParams.get("run_id");
    if (runId) return NextResponse.json(await snapshot(service, await loadRun(service, runId, auth.user.id)));

    const { data: podcasts, error } = await service
      .from("podcasts").select("id,title,language,aspect_ratio,created_at")
      .eq("user_id", auth.user.id).neq("status", "archived")
      .order("created_at", { ascending: false }).limit(30);
    if (error) throw error;
    const { data: runs, error: runsError } = await service
      .from(RUNS).select("id,podcast_id,status,created_at").eq("user_id", auth.user.id)
      .order("created_at", { ascending: false }).limit(30);
    if (runsError) throw runsError;
    const provider = happyWanProvider();
    const warning = provider === "muapi" && (await muapiKeyIsTest()) === true
      ? "MUAPI_API_KEY is a MuAPI TEST key: it returns a fake image instead of a video. Put the real key in Vercel and redeploy. Nothing will be sent until then."
      : null;
    return NextResponse.json({ enabled: true, provider, provider_warning: warning, podcasts: podcasts ?? [], runs: runs ?? [], max_cents: maxCents() });
  } catch (e) { return failure(e); }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  if (!enabled()) return NextResponse.json({ error: "Multi-shot podcast is switched off." }, { status: 404 });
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
      default: throw new HttpError(400, "Unknown action.");
    }
    return NextResponse.json(await snapshot(service, await loadRun(service, run.id, userId)));
  } catch (e) { return failure(e); }
}

function failure(e: unknown) {
  if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof MultishotPlanError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error("[podcast-multishot]", e);
  return NextResponse.json({ error: "Internal server error" }, { status: 500 });
}

// ── Plan ────────────────────────────────────────────────────────────────────

async function buildPlan(service: Service, body: Record<string, unknown>, userId: string) {
  const images = [
    httpsUrl(body.wide_url, "Wide shot"),
    httpsUrl(body.host_url, "Host close-up"),
    httpsUrl(body.guest_url, "Guest close-up"),
  ];
  const blockSeconds = (BLOCK_CHOICES as readonly number[]).includes(Number(body.block_seconds))
    ? Number(body.block_seconds) : DEFAULT_BLOCK_SECONDS;

  const { data: podcast, error: podcastError } = await service
    .from("podcasts").select("id,user_id,language,aspect_ratio").eq("id", String(body.podcast_id ?? "")).maybeSingle();
  if (podcastError) throw podcastError;
  if (!podcast || podcast.user_id !== userId) throw new HttpError(404, "Podcast not found.");

  const [{ data: speakers, error: speakersError }, { data: segments, error: segmentsError }] = await Promise.all([
    service.from("podcast_speakers").select("id,role,name").eq("podcast_id", podcast.id),
    service.from("podcast_segments").select("id,speaker_id,text,audio_url,status").eq("podcast_id", podcast.id).order("order_index"),
  ]);
  if (speakersError) throw speakersError;
  if (segmentsError) throw segmentsError;
  const rows = segments ?? [];
  if (rows.length === 0) throw new HttpError(400, "This podcast has no dialogue yet.");
  if (rows.length > MAX_LINES) throw new HttpError(400, `Too many lines (${MAX_LINES} at most).`);
  if (rows.some((s) => s.status !== "ready" || !s.audio_url)) {
    throw new HttpError(400, "Generate the voices of every line first.");
  }
  const byId = new Map((speakers ?? []).map((s) => [s.id as string, s]));
  const overrides = (body.line_texts && typeof body.line_texts === "object" ? body.line_texts : {}) as Record<string, unknown>;
  const host = (speakers ?? []).find((s) => s.role === "host");
  const guest = (speakers ?? []).find((s) => s.role === "guest");
  if (!host || !guest) throw new HttpError(400, "This podcast needs a host and a guest.");

  const durations = await inBatches(rows, 8, (s) => audioSeconds(s.audio_url as string));
  // The recordings as they are: voice samples and speaking pace come from here.
  const measuredLines: DialogueLine[] = rows.map((s, i) => {
    const seconds = durations[i];
    if (!seconds) throw new HttpError(400, `The audio of line ${i + 1} cannot be read. Generate it again.`);
    return { id: s.id as string, role: byId.get(s.speaker_id)?.role as SpeakerRole, text: s.text as string, seconds, audioUrl: s.audio_url as string };
  });
  // Lines edited before the start keep the pace of their recorded voice.
  const lines = measuredLines.map((measured, i) => {
    if (!Object.hasOwn(overrides, measured.id)) return measured;
    const text = cleanLineText(overrides[measured.id], `Line ${i + 1}`);
    return { ...measured, text, seconds: estimateSeconds(measured, text) };
  });

  const blocks = planBlocks(lines, blockSeconds);
  const rate = centsPerSecond();
  const cast: PromptCast = {
    language: podcast.language as string,
    hostName: shortText(body.host_name, 40) || (host.name as string),
    guestName: shortText(body.guest_name, 40) || (guest.name as string),
    hostLook: shortText(body.host_look),
    guestLook: shortText(body.guest_look),
  };
  const warnings: string[] = [];
  if (!cast.hostLook || !cast.guestLook) {
    warnings.push("Describe both hosts in a few words (e.g. 'man, navy turtleneck'): without it the model can give a line the wrong voice.");
  }
  if (/^(host|guest)$/i.test(cast.hostName) || /^(host|guest)$/i.test(cast.guestName)) {
    warnings.push("The hosts are called 'Host' and 'Guest': their real first names help the model keep each voice with its face.");
  }
  return {
    podcastId: podcast.id as string,
    aspectRatio: podcast.aspect_ratio as "16:9" | "9:16",
    inputs: {
      imageUrls: images,
      // Picked on measured durations: an edited line still has its original recording.
      audioUrls: [pickVoiceSample(measuredLines, "host").audioUrl, pickVoiceSample(measuredLines, "guest").audioUrl],
      cast,
      plan: blocks.map((b) => ({ index: b.index, lines: b.lines.map(storedLine) })),
    } satisfies RunInputs,
    warnings,
    rate,
    totalSeconds: planSeconds(blocks),
    totalCents: blocks.reduce((sum, b) => sum + costCents(b.seconds, rate), 0),
    blocks: blocks.map((b) => ({ ...b, prompt: buildBlockPrompt(b, cast) })),
  };
}

type Plan = Awaited<ReturnType<typeof buildPlan>>;

function publicPlan(plan: Plan) {
  return {
    total_seconds: plan.totalSeconds,
    total_cents: plan.totalCents,
    max_cents: maxCents(),
    within_cap: plan.totalCents <= maxCents(),
    warnings: plan.warnings,
    host_name: plan.inputs.cast.hostName,
    guest_name: plan.inputs.cast.guestName,
    blocks: plan.blocks.map((b) => ({
      index: b.index, seconds: b.seconds, cents: costCents(b.seconds, plan.rate), prompt: b.prompt,
      lines: b.lines.map((l) => ({ id: l.id, role: l.role, shot: l.shot, text: l.text })),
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
    throw new HttpError(400, `This podcast costs ${usd(plan.totalCents)}, above the ${usd(cap)} cap.`);
  }
  if (body.confirm_cents !== plan.totalCents) {
    throw new HttpError(409, `The price is ${usd(plan.totalCents)}. Confirm this amount to start.`);
  }
  const { data: run, error } = await service.from(RUNS).insert({
    podcast_id: plan.podcastId, user_id: userId, aspect_ratio: plan.aspectRatio, inputs: plan.inputs,
    cents_per_second: plan.rate, max_cents: cap,
  }).select("*").single();
  if (error) {
    if ((error as { code?: string }).code === "23505") throw new HttpError(409, "This podcast already has an open run.");
    throw error;
  }
  const { error: blocksError } = await service.from(BLOCKS).insert(
    plan.blocks.map((b) => ({ run_id: run.id, block_index: b.index, seconds: b.seconds, prompt: b.prompt })),
  );
  if (blocksError) {
    await service.from(RUNS).update({ status: "cancelled", error_message: "Could not save the plan" }).eq("id", run.id);
    throw blocksError;
  }
  const blocks = await loadBlocks(service, run.id);
  await sendBlock(service, run as RunRow, blocks[0]);
  return snapshot(service, await loadRun(service, run.id, userId));
}

async function continueRun(service: Service, run: RunRow, confirm: unknown, onlyNext: boolean) {
  mustBeActive(run);
  const blocks = await loadBlocks(service, run.id);
  if (blocks[0]?.status !== "ready") throw new HttpError(409, "Watch the first block before sending the others.");
  // Blocks whose text was edited after their video come first: they are redone with the new text.
  const planned = [...blocks.filter((b) => b.status === "ready" && textChanged(run, b.block_index)), ...blocks.filter((b) => b.status === "planned")]
    .slice(0, onlyNext ? 1 : undefined);
  if (planned.length === 0) throw new HttpError(409, "Every block has already been sent.");
  const cents = planned.reduce((sum, b) => sum + costCents(b.seconds, run.cents_per_second), 0);
  if (confirm !== cents) throw new HttpError(409, `The price is ${usd(cents)}. Confirm this amount to continue.`);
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
  if (!block) throw new HttpError(404, "Block not found.");
  if (!["ready", "failed", "uncertain"].includes(block.status)) throw new HttpError(409, "This block is not finished.");
  if (block.status === "uncertain" && body.checked_with_provider !== true) {
    throw new HttpError(409, "This block may already be billed: check the provider's dashboard first.");
  }
  const cents = costCents(block.seconds, run.cents_per_second);
  if (body.confirm_cents !== cents) throw new HttpError(409, `The price is ${usd(cents)}. Confirm this amount to redo it.`);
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
  if (!claimed) throw new HttpError(409, "This block has just been sent by another request.");

  const mark = async (patch: Record<string, unknown>) => {
    const { error } = await service.from(BLOCKS).update(patch).eq("id", block.id).eq("attempt", attempt);
    if (error) throw error;
  };
  const cents = costCents(block.seconds, run.cents_per_second);
  if (!(await moveReserved(service, run.id, cents))) {
    await mark({ status: block.status, error_message: block.error_message });
    throw new HttpError(409, `Cap reached: ${usd(run.max_cents)} for this run.`);
  }
  try {
    const task = await submitHappyWan({
      prompt: block.prompt, imageUrls: run.inputs.imageUrls, audioUrls: run.inputs.audioUrls,
      seconds: block.seconds, aspectRatio: run.aspect_ratio,
    });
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
  if (!cast || !stored) throw new HttpError(409, "This run was started before text editing existed.");
  const block = (await loadBlocks(service, run.id)).find((b) => b.block_index === body.block_index);
  if (!block) throw new HttpError(404, "Block not found.");
  if (!["planned", "failed", "ready"].includes(block.status)) {
    throw new HttpError(409, "This block is being generated or may be billed: its text cannot change now.");
  }
  const texts = Array.isArray(body.texts) ? body.texts : [];
  if (texts.length !== stored.lines.length) throw new HttpError(400, "One text per line is required.");

  const lines = stored.lines.map((line, i) => {
    const text = cleanLineText(texts[i], `Line ${i + 1}`);
    return { ...line, text, seconds: estimateSeconds(line, text), audioUrl: "" };
  });
  const layout = layoutBlock(stored.index, lines);
  const { data: saved, error } = await service.from(BLOCKS)
    .update({ seconds: layout.seconds, prompt: buildBlockPrompt(layout, cast) })
    .eq("id", block.id).eq("status", block.status).eq("attempt", block.attempt)
    .select("id").maybeSingle();
  if (error) throw error;
  if (!saved) throw new HttpError(409, "This block has just changed: reload and try again.");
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
      await mark({ status: "uncertain", error_message: "Interrupted while sending: it may have been billed." });
    }
    if (block.status !== "processing" || downloads >= 2) continue;
    try {
      const result = await pollHappyWan({ statusUrl: block.status_url ?? "", responseUrl: block.response_url ?? "" });
      if (result.status === "ready" && looksLikeImage(result.videoUrl)) {
        await mark({ status: "failed", error_message: "The provider returned an image, not a video." });
        continue;
      }
      if (result.status === "failed") await mark({ status: "failed", error_message: result.error });
      if (result.status === "ready") {
        downloads += 1;
        const key = `podcast/multishot/${run.id}/${block.block_index}-${block.attempt}.mp4`;
        await mark({ status: "ready", video_url: await downloadAndUploadToR2(result.videoUrl, key), error_message: null });
      }
    } catch (e) {
      console.warn("[podcast-multishot] poll", block.id, e); // stays "processing", retried at the next poll
    }
  }
}

async function assemble(service: Service, run: RunRow) {
  const stuck = run.status === "assembling" && age(run.updated_at) > STUCK_ASSEMBLY_MS;
  if (run.status !== "active" && run.status !== "failed" && !stuck) throw new HttpError(409, "This run cannot be assembled.");
  const blocks = await loadBlocks(service, run.id);
  if (blocks.length === 0 || blocks.some((b) => b.status !== "ready")) throw new HttpError(409, "Every block must be ready first.");
  const { data: claimed, error } = await service.from(RUNS).update({ status: "assembling", error_message: null })
    .eq("id", run.id).eq("status", run.status).eq("updated_at", run.updated_at).select("id").maybeSingle();
  if (error) throw error;
  if (!claimed) throw new HttpError(409, "Already being assembled.");
  try {
    await triggerAssemblePodcastMultishot(run.id);
  } catch (e) {
    await service.from(RUNS).update({ status: "active", error_message: "Could not start the assembly" })
      .eq("id", run.id).eq("status", "assembling");
    console.error("[podcast-multishot] assemble", e);
    throw new HttpError(502, "Could not start the assembly.");
  }
}

async function cancel(service: Service, run: RunRow) {
  if (run.status !== "active" && run.status !== "failed") throw new HttpError(409, "This run is already closed.");
  const blocks = await loadBlocks(service, run.id);
  if (blocks.some((b) => b.status === "processing" || b.status === "submitting")) {
    throw new HttpError(409, "A block is being generated: wait for it to finish.");
  }
  const { error } = await service.from(RUNS).update({ status: "cancelled" }).eq("id", run.id).eq("status", run.status);
  if (error) throw error;
}

// ── Reads ───────────────────────────────────────────────────────────────────

async function loadRun(service: Service, id: unknown, userId: string): Promise<RunRow> {
  const { data, error } = await service.from(RUNS).select("*").eq("id", String(id ?? "")).maybeSingle();
  if (error) throw error;
  if (!data || data.user_id !== userId) throw new HttpError(404, "Run not found.");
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
      max_cents: run.max_cents, final_url: run.final_url, error: run.error_message,
    },
    blocks: blocks.map((b) => {
      const lines = run.inputs.plan?.find((p) => p.index === b.block_index)?.lines;
      return {
        index: b.block_index, seconds: b.seconds, cents: costCents(b.seconds, run.cents_per_second),
        status: b.status, video_url: b.status === "ready" ? b.video_url : null, error: b.error_message,
        lines: lines?.map((l) => ({ role: l.role, shot: l.shot, text: l.text })) ?? null,
        text_changed: b.status === "ready" && textChanged(run, b.block_index),
        editable: !!lines && !!run.inputs.cast && run.status === "active" && ["planned", "failed", "ready"].includes(b.status),
      };
    }),
    host_name: run.inputs.cast?.hostName ?? null,
    guest_name: run.inputs.cast?.guestName ?? null,
  };
}

function mustBeActive(run: RunRow) {
  if (run.status !== "active") throw new HttpError(409, "This run is closed.");
}
const age = (iso: string) => Date.now() - new Date(iso).getTime();
const usd = (cents: number) => `$${(cents / 100).toFixed(2)}`;
