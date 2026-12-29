import { createServiceClient } from "@/lib/supabase/service";
import { manifest } from "./template";
import { centsToUsd, usdToCents } from "./money";
import { gateBlockers } from "./gate-blockers";

export const privateHeaders = { "Cache-Control": "private, no-store", "Vary": "Cookie" };
/** Each Modal app has its own address. Viggle Remake and Studio Remplacer share Model Jutsu's secret: same administrator, same kind of work. */
export function dispatchTarget(runtime?: string): { url?: string; secret?: string } {
  if (runtime === "modeljutsu-video@1") return { url: process.env.MODELJUTSU_DISPATCH_URL, secret: process.env.MODELJUTSU_DISPATCH_SECRET };
  if (runtime === "viggle-remake@1") return { url: process.env.REMAKE_DISPATCH_URL, secret: process.env.MODELJUTSU_DISPATCH_SECRET };
  if (runtime === "simplijutsu-video@1") return { url: process.env.SIMPLIJUTSU_DISPATCH_URL, secret: process.env.MODELJUTSU_DISPATCH_SECRET };
  return { url: process.env.COMFY_DISPATCH_URL, secret: process.env.COMFY_DISPATCH_SECRET };
}
export async function dispatchRun(runId: string, runtime?: string) {
  const { url, secret } = dispatchTarget(runtime);
  if (!url || !secret || new URL(url).protocol !== "https:") throw new Error("Comfy dispatcher is not configured");
  const response = await fetch(url, { method:"POST", headers:{"Content-Type":"application/json","x-comfy-secret":secret},
    body:JSON.stringify({run_id:runId}), signal:AbortSignal.timeout(10_000), redirect:"error" });
  if (!response.ok) throw new Error("H3 dispatch unavailable");
  const db = createServiceClient();
  const {error} = await db.from("comfy_dispatch_outbox").update({delivered_at:new Date().toISOString()}).eq("run_id",runId);
  if (error) throw new Error("Dispatch acknowledgement unavailable");
}
/** Fixed H3 reservation, mirrored from `admit_comfy_admin_run`; followed, never blocking. */
const H3_RESERVE_USD = "0.75";

export async function pilotState(userId: string) {
  const db = createServiceClient();
  const {data:gate,error} = await db.from("comfy_admin_gate").select("enabled,rights_confirmed_at,allowed_user_id,expires_at,remaining_runs,unlimited_runs,committed_usd").eq("id",true).single();
  if (error || !gate) return {ready:false, reason:"H3 pilot migration or activation is pending", blockers:[{code:"gate_missing" as const, message:"H3 pilot migration or activation is pending"}], manifest};
  const blockers = gateBlockers({
    envEnabled: process.env.COMFY_ADMIN_ENABLED === "true",
    executorConfigured: !!process.env.COMFY_DISPATCH_URL && !!process.env.COMFY_DISPATCH_SECRET,
    gate: { enabled: gate.enabled, allowed_user_id: gate.allowed_user_id, expires_at: gate.expires_at, remaining_runs: gate.unlimited_runs ? Infinity : gate.remaining_runs, confirmed_at: gate.rights_confirmed_at },
    userId, confirmation: "rights",
  });
  const ready = blockers.length === 0;
  // Admin-only view; reservations are commitments, not invoiced cost.
  const allowance = gate.allowed_user_id===userId ? {
    remaining_runs: gate.remaining_runs, unlimited_runs: gate.unlimited_runs,
    committed_usd: centsToUsd(usdToCents(gate.committed_usd, "ceil")),
    expires_at: gate.expires_at,
  } : null;
  // Per-run application reservation, mirrored from admit_comfy_admin_run (not an invoice, not a Modal limit).
  const reservation_usd = centsToUsd(usdToCents(H3_RESERVE_USD, "ceil"));
  return {ready,reason:ready?"Authorized GPU runs are available":blockers[0].message,blockers,manifest,allowance,reservation_usd};
}

type RuntimeGateRow = {
  enabled: boolean; licence_confirmed_at: string | null; allowed_user_id: string | null; expires_at: string | null;
  remaining_runs: number; unlimited_runs: boolean; committed_usd: number | string; reserve_usd: number | string;
};

/** Readiness for runtimes admitted through `comfy_runtime_gates` (not the H3 pilot gate). */
export async function runtimeGateState(userId: string, runtime: string, enabledEnv: string) {
  const db = createServiceClient();
  const {data:gate,error} = await db.from("comfy_runtime_gates")
    .select("enabled,licence_confirmed_at,allowed_user_id,expires_at,remaining_runs,unlimited_runs,committed_usd,reserve_usd")
    .eq("runtime",runtime).maybeSingle<RuntimeGateRow>();
  if (error || !gate) return {ready:false, reason:"Runtime migration or licence validation is pending", blockers:[{code:"gate_missing" as const, message:"Runtime migration or licence validation is pending"}], allowance:null, licence_confirmed:false};
  const reserve = Number(gate.reserve_usd);
  const target = dispatchTarget(runtime);
  const blockers = gateBlockers({
    envEnabled: process.env[enabledEnv] === "true",
    executorConfigured: !!target.url && !!target.secret,
    gate: { enabled: gate.enabled, allowed_user_id: gate.allowed_user_id, expires_at: gate.expires_at, remaining_runs: gate.unlimited_runs ? Infinity : gate.remaining_runs, confirmed_at: gate.licence_confirmed_at },
    userId, confirmation: "licence",
  });
  const ready = blockers.length === 0;
  const allowance = gate.allowed_user_id===userId ? {
    remaining_runs: gate.remaining_runs, unlimited_runs: gate.unlimited_runs,
    committed_usd: centsToUsd(usdToCents(gate.committed_usd, "ceil")),
    expires_at: gate.expires_at,
    reserve_usd: reserve,
  } : null;
  const reason = ready ? "Authorized GPU runs are available" : blockers[0].message;
  // Per-run application reservation, read from the gate row (not an invoice, not a Modal limit).
  const reserveCents = usdToCents(gate.reserve_usd, "ceil");
  const reservation_usd = reserveCents === null ? null : centsToUsd(reserveCents);
  return {ready, reason, blockers, allowance, licence_confirmed: !!gate.licence_confirmed_at, reservation_usd};
}
