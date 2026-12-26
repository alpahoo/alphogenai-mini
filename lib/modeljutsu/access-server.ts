import { sendSpendAlertEmail } from "@/lib/email";
import { createServiceClient } from "@/lib/supabase/service";
import { accessView, MODELJUTSU_RUNTIME, type ModelJutsuAccess, type ModelJutsuGate, type ModelJutsuUsage } from "./access";

/** Current settings and estimated spending of the authorized administrator; null for any other account. */
export async function readAccess(user: { id: string; email: string }): Promise<ModelJutsuAccess | null> {
  const db = createServiceClient();
  const { data: gate, error } = await db.from("comfy_runtime_gates")
    .select("enabled,expires_at,remaining_runs,unlimited_runs,monthly_alert_usd,alert_sent_month")
    .eq("runtime", MODELJUTSU_RUNTIME).eq("allowed_user_id", user.id).maybeSingle();
  if (error) throw new Error("Model Jutsu settings unavailable");
  if (!gate) return null;
  const { data: usage, error: usageError } = await db.rpc("modeljutsu_usage", { p_user: user.id });
  if (usageError || !usage) throw new Error("Model Jutsu usage unavailable");
  const { month } = usage as ModelJutsuUsage;
  const view = accessView(gate as ModelJutsuGate, usage as ModelJutsuUsage);
  if (view.alert && gate.alert_sent_month !== month) await alertOnce(user.email, month, view);
  return view;
}

/** One e-mail per month: the row is claimed first, and released if the e-mail could not be sent. */
async function alertOnce(to: string, month: string, view: ModelJutsuAccess) {
  const db = createServiceClient();
  const { data: claimed } = await db.from("comfy_runtime_gates").update({ alert_sent_month: month })
    .eq("runtime", MODELJUTSU_RUNTIME).or(`alert_sent_month.is.null,alert_sent_month.neq.${month}`).select("runtime");
  if (!claimed?.length) return;
  try {
    await sendSpendAlertEmail({ to, monthUsd: view.spend.month_usd, thresholdUsd: view.monthly_alert_usd ?? 0 });
  } catch {
    console.error("modeljutsu_spend_alert_email_failed");
    await db.from("comfy_runtime_gates").update({ alert_sent_month: null }).eq("runtime", MODELJUTSU_RUNTIME).eq("alert_sent_month", month);
  }
}
