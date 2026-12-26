import { sendSpendAlertEmail } from "@/lib/email";
import { createServiceClient } from "@/lib/supabase/service";
import { accessView, type EngineAccess, type EngineGate, type EngineUsage } from "./access";
import { ACCESS_ENGINES, type AccessSlug } from "./access-engines";

type Db = ReturnType<typeof createServiceClient>;

/** MiniMax H3 keeps its own single-row gate; every other engine has one row per runtime. */
const gateUpdate = (db: Db, slug: AccessSlug, patch: Record<string, unknown>) => slug === "minimax-h3"
  ? db.from("comfy_admin_gate").update(patch).eq("id", true)
  : db.from("comfy_runtime_gates").update(patch).eq("runtime", ACCESS_ENGINES[slug].runtime);

/** Current settings and estimated spending of the authorized administrator; null for any other account. */
export async function readAccess(slug: AccessSlug, user: { id: string; email: string }): Promise<EngineAccess | null> {
  const db = createServiceClient();
  const columns = "enabled,expires_at,remaining_runs,unlimited_runs,monthly_alert_usd,alert_sent_month";
  const { data: gate, error } = await (slug === "minimax-h3"
    ? db.from("comfy_admin_gate").select(columns).eq("id", true)
    : db.from("comfy_runtime_gates").select(columns).eq("runtime", ACCESS_ENGINES[slug].runtime)
  ).eq("allowed_user_id", user.id).maybeSingle();
  if (error) throw new Error("Engine settings unavailable");
  if (!gate) return null;
  const { data: usage, error: usageError } = await db.rpc("comfy_usage", { p_user: user.id, p_runtime: ACCESS_ENGINES[slug].runtime });
  if (usageError || !usage) throw new Error("Engine usage unavailable");
  const { month } = usage as EngineUsage;
  const view = accessView(slug, gate as EngineGate, usage as EngineUsage);
  if (view.alert && gate.alert_sent_month !== month) await alertOnce(db, slug, user.email, month, view);
  return view;
}

/** False when this account is not the one authorized for the engine. */
export async function saveAccess(slug: AccessSlug, userId: string, patch: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await gateUpdate(createServiceClient(), slug, patch).eq("allowed_user_id", userId).select("enabled");
  if (error) throw new Error("Engine settings unavailable");
  return !!data?.length;
}

/** One e-mail per month: the row is claimed first, and released if the e-mail could not be sent. */
async function alertOnce(db: Db, slug: AccessSlug, to: string, month: string, view: EngineAccess) {
  const { data: claimed } = await gateUpdate(db, slug, { alert_sent_month: month })
    .or(`alert_sent_month.is.null,alert_sent_month.neq.${month}`).select("enabled");
  if (!claimed?.length) return;
  const { label, page } = ACCESS_ENGINES[slug];
  try {
    await sendSpendAlertEmail({ to, engine: label, page, monthUsd: view.spend.month_usd, thresholdUsd: view.monthly_alert_usd ?? 0 });
  } catch {
    console.error("engine_spend_alert_email_failed");
    await gateUpdate(db, slug, { alert_sent_month: null }).eq("alert_sent_month", month);
  }
}
