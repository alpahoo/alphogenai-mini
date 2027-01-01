import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "../middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadAndUploadToR2 } from "@/lib/r2";
import { HappyWanSubmitError, isPublicHttps, type SingleTakeInput } from "@/lib/happywan-types";
import { muapiBalance, muapiKeyIsTest, pollMuapi, quoteMuapiSingleTake, submitMuapiSingleTake } from "@/lib/happywan-muapi";
import { isMetasoTask, metasoBalance, pollMetaso, quoteMetasoSingleTake, submitMetasoSingleTake } from "@/lib/happywan-metaso";
import { DirectorError, askDirector, directorEnabled, parseDirectorRequest } from "@/lib/single-take-director-llm";
import { usd } from "@/lib/renders";
import { passVideo } from "@/lib/video-sound";
import { TakeInputError, buildTakePrompt, parseTakeInputs, sentVideoSeconds, takeUrls, takeWarnings, type TakeInputs, type TakeProvider } from "@/lib/single-take";

/**
 * /api/admin/single-take — one continuous shot (HappyWan) from an image, from references and voices, or as the
 * rest of an existing video. Made by MuAPI or Metaso, as chosen on the page. Admin only, off by default.
 *
 *   GET                     the administrator's last takes
 *   POST { action: "quote" }  free: the provider's own price, the prompt, advice
 *   POST { action: "start" }  pays for ONE take, only at the price just shown
 *   POST { action: "poll" }   free: asks where one take stands, copies the finished video
 *   POST { action: "close" }  free: puts a doubtful take aside once checked with the provider
 *   POST { action: "direct" } the director (language model) rewrites the script: advice only,
 *                             off unless SINGLE_TAKE_DIRECTOR_ENABLED=true; it never starts a take
 *
 * Spending rules:
 *  - the price is asked again at the start: if it moved, nothing is sent;
 *  - the row is written before sending; its id comes from the page, so a double click is one take;
 *  - one open take at a time (unique index);
 *  - an unclear answer is never resent: the administrator checks the provider's dashboard first.
 */
export const maxDuration = 120; // Metaso fetches the files before it answers

const TABLE = "single_takes";
const DEFAULT_MAX_CENTS = 500;
const STUCK_SUBMIT_MS = 3 * 60_000; // longer than maxDuration
const STUCK_PROCESSING_MS = 60 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Service = ReturnType<typeof createServiceClient>;
interface TakeRow {
  id: string;
  user_id: string;
  status: "submitting" | "processing" | "ready" | "failed" | "uncertain";
  inputs: TakeInputs;
  seconds: number;
  resolution: string;
  cents: number;
  billed_cents: number | null;
  status_url: string | null;
  video_url: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const enabled = () => process.env.SINGLE_TAKE_ENABLED === "true";
function maxCents(): number {
  const n = Number(process.env.SINGLE_TAKE_MAX_CENTS);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : DEFAULT_MAX_CENTS;
}
const age = (iso: string) => Date.now() - new Date(iso).getTime();

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  if (!enabled()) return NextResponse.json({ enabled: false, takes: [] });
  try {
    const sound = new URL(request.url).searchParams.get("sound");
    if (sound) {
      const { data, error } = await createServiceClient().from(TABLE).select("video_url").eq("id", sound).eq("user_id", auth.user.id).maybeSingle();
      if (error) throw error;
      if (!data?.video_url) throw new HttpError(404, "Cette prise n'a pas de vidéo.");
      return await passVideo(data.video_url);
    }
    const { data, error } = await createServiceClient().from(TABLE).select("*")
      .eq("user_id", auth.user.id).order("created_at", { ascending: false }).limit(20);
    if (error) throw error;
    return NextResponse.json({
      enabled: true,
      director: directorEnabled(),
      provider_warnings: { muapi: await muapiKeyWarning(), metaso: process.env.METASO_API_KEY ? null : "METASO_API_KEY manque dans Vercel : le prix de Metaso s'affiche, mais rien ne peut être envoyé." } satisfies Record<TakeProvider, string | null>,
      takes: ((data ?? []) as TakeRow[]).map(publicTake),
    });
  } catch (e) { return failure(e); }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (auth.response) return auth.response;
  if (!enabled()) return NextResponse.json({ error: "Plan unique est désactivé." }, { status: 404 });
  try {
    const body = (await request.json().catch(() => ({})) ?? {}) as Record<string, unknown>;
    if (body.action === "quote") return NextResponse.json(await quote(readInputs(body)));
    if (body.action === "direct") {
      if (!directorEnabled()) throw new HttpError(404, "Le réalisateur est désactivé (SINGLE_TAKE_DIRECTOR_ENABLED).");
      return NextResponse.json(await askDirector(parseDirectorRequest(body)));
    }
    const service = createServiceClient();
    if (body.action === "start") return NextResponse.json({ take: await start(service, body, auth.user.id) }, { status: 202 });
    if (body.action === "poll") return NextResponse.json({ take: await poll(service, body.id, auth.user.id) });
    if (body.action === "close") return NextResponse.json({ take: await close(service, body.id, auth.user.id) });
    throw new HttpError(400, "Action inconnue.");
  } catch (e) { return failure(e); }
}

function failure(e: unknown) {
  if (e instanceof HttpError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof DirectorError) return NextResponse.json({ error: e.message }, { status: e.status });
  if (e instanceof TakeInputError) return NextResponse.json({ error: e.message }, { status: 400 });
  console.error("[single-take]", e);
  return NextResponse.json({ error: "Erreur du serveur. Réessayez." }, { status: 500 });
}

async function muapiKeyWarning(): Promise<string | null> {
  if (!process.env.MUAPI_API_KEY) return "MUAPI_API_KEY manque : rien ne peut être envoyé.";
  return (await muapiKeyIsTest()) === true
    ? "MUAPI_API_KEY est une clé de TEST : elle renvoie une fausse image au lieu d'une vidéo. Rien ne sera envoyé tant que la vraie clé n'est pas en place."
    : null;
}

function readInputs(body: Record<string, unknown>): TakeInputs {
  const inputs = parseTakeInputs(body);
  const bad = takeUrls(inputs).find((url) => !isPublicHttps(url));
  if (bad) throw new HttpError(400, `Il faut une adresse https:// publique, pas : ${bad.slice(0, 120)}`);
  return inputs;
}

function takeOf(i: TakeInputs): SingleTakeInput {
  const common = { prompt: buildTakePrompt(i), seconds: i.seconds, resolution: i.resolution };
  const urls = (refs: { url: string }[]) => refs.map((r) => r.url);
  if (i.mode === "references") {
    return { ...common, mode: i.mode, imageUrls: urls(i.images), videoUrls: urls(i.videos), videoSeconds: sentVideoSeconds(i), audioUrls: urls(i.voices), aspectRatio: i.aspect };
  }
  return i.mode === "extend" ? { ...common, mode: i.mode, videoUrl: i.video_url, videoSeconds: i.video_seconds } : { ...common, mode: i.mode, imageUrl: i.image_url };
}

/** `credits`: what Metaso really debits; its cents are only their value. */
async function priceOf(inputs: TakeInputs): Promise<{ cents: number; credits?: number }> {
  const take = takeOf(inputs);
  try { return inputs.provider === "metaso" ? await quoteMetasoSingleTake(take) : { cents: await quoteMuapiSingleTake(take) }; } catch (e) {
    if (e instanceof HappyWanSubmitError) throw new HttpError(503, e.message);
    console.warn("[single-take] price", e);
    throw new HttpError(502, "Le prix du fournisseur est indisponible pour le moment. Rien n'a été envoyé.");
  }
}

/** Only advice: the provider decides, and a refusal costs nothing. */
async function balanceWarning(price: { cents: number; credits?: number }): Promise<string[]> {
  if (price.credits !== undefined) {
    const left = await metasoBalance();
    return left !== null && left < price.credits ? [`Il ne reste que ${left} crédits chez Metaso pour ${price.credits} nécessaires : rechargez d'abord, sinon la prise sera refusée.`] : [];
  }
  const left = await muapiBalance();
  return left !== null && left * 100 < price.cents ? [`Il ne reste que ${usd(left * 100)} chez MuAPI pour ${usd(price.cents)} nécessaires : rechargez d'abord, sinon la prise sera refusée.`] : [];
}

async function quote(inputs: TakeInputs) {
  const price = await priceOf(inputs);
  const cap = maxCents();
  return {
    ...price, max_cents: cap, within_cap: price.cents <= cap, prompt: buildTakePrompt(inputs),
    warnings: [...await balanceWarning(price), ...takeWarnings(inputs)],
  };
}

async function start(service: Service, body: Record<string, unknown>, userId: string) {
  const inputs = readInputs(body);
  const id = typeof body.id === "string" && UUID.test(body.id) ? body.id.toLowerCase() : null;
  if (!id) throw new HttpError(400, "Demandez d'abord le prix.");
  const { cents } = await priceOf(inputs);
  if (cents > maxCents()) throw new HttpError(400, `Cette prise coûte ${usd(cents)}, au-dessus du plafond de ${usd(maxCents())}.`);
  if (body.confirm_cents !== cents) throw new HttpError(409, `Le prix est maintenant de ${usd(cents)}. Confirmez ce montant pour lancer.`);

  const { data: doubtful, error: doubtError } = await service.from(TABLE).select("id").eq("user_id", userId).eq("status", "uncertain").limit(1);
  if (doubtError) throw doubtError;
  if (doubtful?.length) {
    throw new HttpError(409, "Une prise précédente a peut-être été facturée sans réponse. Vérifiez-la, puis fermez-la dans la liste avant de payer à nouveau.");
  }

  const take = takeOf(inputs);
  const { error: insertError } = await service.from(TABLE).insert({
    id, user_id: userId, status: "submitting", inputs, prompt: take.prompt,
    seconds: inputs.seconds, resolution: inputs.resolution, cents,
  });
  if (insertError) {
    if ((insertError as { code?: string }).code === "23505") throw new HttpError(409, "Une prise est déjà en cours : attendez qu'elle se termine.");
    throw insertError;
  }

  let patch: Record<string, unknown>;
  try {
    const task = inputs.provider === "metaso" ? await submitMetasoSingleTake(take, id) : await submitMuapiSingleTake(take);
    patch = { status: "processing", request_id: task.requestId, status_url: task.statusUrl };
  } catch (e) {
    const refused = e instanceof HappyWanSubmitError && e.charged === "no";
    patch = { status: refused ? "failed" : "uncertain", error_message: (e instanceof Error ? e.message : String(e)).slice(0, 500) };
  }
  const { error } = await service.from(TABLE).update(patch).eq("id", id).eq("status", "submitting");
  if (error) {
    // The only trace of a paid request: keep it in the logs. The row turns "uncertain" at the next poll.
    console.error("[single-take] sent but not saved", id, patch.request_id);
    throw error;
  }
  return publicTake(await load(service, id, userId));
}

/** The administrator has looked at the provider's dashboard: the doubtful take no longer blocks a new one. */
async function close(service: Service, rawId: unknown, userId: string) {
  const row = await load(service, rawId, userId);
  if (row.status !== "uncertain") throw new HttpError(409, "Seule une prise incertaine peut être fermée.");
  const { error } = await service.from(TABLE)
    .update({ status: "failed", error_message: "Fermée après vérification chez le fournisseur." }).eq("id", row.id).eq("status", "uncertain");
  if (error) throw error;
  return publicTake(await load(service, row.id, userId));
}

async function poll(service: Service, rawId: unknown, userId: string) {
  const row = await load(service, rawId, userId);
  const mark = async (patch: Record<string, unknown>) => {
    const { error } = await service.from(TABLE).update(patch).eq("id", row.id).eq("status", row.status);
    if (error) throw error;
  };
  if (row.status === "submitting" && age(row.updated_at) > STUCK_SUBMIT_MS) {
    await mark({ status: "uncertain", error_message: "Interrompue pendant l'envoi : elle a peut-être été facturée." });
  }
  // A doubtful take that has an address can still be finished: asking again is free.
  if (row.status_url && (row.status === "processing" || row.status === "uncertain")) {
    try {
      const result = await (isMetasoTask(row.status_url) ? pollMetaso : pollMuapi)(row.status_url);
      if (result.status === "failed") await mark({ status: "failed", error_message: result.error });
      if (result.status === "ready") {
        await mark({ status: "ready", video_url: await downloadAndUploadToR2(result.videoUrl, `single-take/${row.id}.mp4`), billed_cents: result.billedCents ?? null, error_message: null });
      }
      if (result.status === "processing") await expire(row, mark);
    } catch (e) {
      console.warn("[single-take] poll", row.id, e); // asked again at the next poll
      await expire(row, mark);
    }
  }
  return publicTake(await load(service, row.id, userId));
}

async function expire(row: TakeRow, mark: (patch: Record<string, unknown>) => Promise<void>) {
  if (row.status === "processing" && age(row.created_at) > STUCK_PROCESSING_MS) {
    await mark({ status: "uncertain", error_message: "Aucun résultat après une heure. Elle a peut-être été facturée : vérifiez à nouveau, ou regardez le tableau de bord du fournisseur." });
  }
}

async function load(service: Service, id: unknown, userId: string): Promise<TakeRow> {
  const valid = typeof id === "string" && UUID.test(id);
  const { data, error } = valid
    ? await service.from(TABLE).select("*").eq("id", id.toLowerCase()).eq("user_id", userId).maybeSingle()
    : { data: null, error: null };
  if (error) throw error;
  if (!data) throw new HttpError(404, "Prise introuvable.");
  return data as TakeRow;
}

function publicTake(row: TakeRow) {
  return {
    id: row.id, status: row.status, seconds: row.seconds, resolution: row.resolution, cents: row.cents, billed_cents: row.billed_cents ?? null,
    video_url: row.status === "ready" ? row.video_url : null, error: row.error_message,
    can_check: !!row.status_url, created_at: row.created_at, inputs: row.inputs,
  };
}
