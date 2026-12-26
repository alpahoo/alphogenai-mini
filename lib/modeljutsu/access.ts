import { InputError } from "@/lib/comfy/template";

export const MODELJUTSU_RUNTIME = "modeljutsu-video@1";
/**
 * Estimated Modal cost per GPU second, from the invoice of 26 Dec 2026: $0.70 for 273 s, $0.91 for 356 s.
 * Modal publishes the real cost later, so the live figures are always shown as estimates.
 */
export const MODELJUTSU_USD_PER_SECOND = 0.0026;
export const MAX_RUNS = 10_000;
const MAX_YEARS = 10;

export type ModelJutsuUsage = {
  month: string; today_seconds: number; month_seconds: number; previous_month_seconds: number; month_runs: number; running: number;
};
export type ModelJutsuGate = {
  enabled: boolean; expires_at: string | null; remaining_runs: number; unlimited_runs: boolean; monthly_alert_usd: number | string | null;
};
export type ModelJutsuAccess = {
  enabled: boolean; expires_at: string | null; remaining_runs: number; unlimited_runs: boolean; monthly_alert_usd: number | null;
  spend: { today_usd: number; month_usd: number; previous_month_usd: number; month_runs: number; running: boolean };
  alert: boolean;
};

const usd = (seconds: unknown) => Math.round(Number(seconds) * MODELJUTSU_USD_PER_SECOND * 100) / 100;

export function accessView(gate: ModelJutsuGate, usage: ModelJutsuUsage): ModelJutsuAccess {
  const threshold = gate.monthly_alert_usd === null ? null : Number(gate.monthly_alert_usd);
  const month = usd(usage.month_seconds);
  return {
    enabled: gate.enabled, expires_at: gate.expires_at, remaining_runs: gate.remaining_runs, unlimited_runs: gate.unlimited_runs,
    monthly_alert_usd: threshold,
    spend: { today_usd: usd(usage.today_seconds), month_usd: month, previous_month_usd: usd(usage.previous_month_seconds),
      month_runs: Number(usage.month_runs), running: Number(usage.running) > 0 },
    alert: threshold !== null && month >= threshold,
  };
}

/** Only the settings the administrator may change; the account, the licence and the runtime are never editable here. */
export function parseAccessPatch(body: unknown, now = Date.now()): Record<string, unknown> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("Réglages invalides");
  const source = body as Record<string, unknown>, patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (key === "enabled" || key === "unlimited_runs") {
      if (typeof value !== "boolean") throw new InputError("Réglages invalides");
      patch[key] = value;
    } else if (key === "remaining_runs") {
      if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > MAX_RUNS) throw new InputError(`Le nombre de rendus doit être compris entre 0 et ${MAX_RUNS}`);
      patch[key] = value;
    } else if (key === "monthly_alert_usd") {
      if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 1 || value > 100_000)) throw new InputError("Le seuil d'alerte doit être d'au moins 1 $");
      patch[key] = value;
      patch.alert_sent_month = null; // A new threshold may alert again this month.
    } else if (key === "expires_on") {
      const end = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T23:59:59Z`) : NaN;
      if (!(end > now) || new Date(end).toISOString().slice(0, 10) !== value) throw new InputError("La date de fin doit être valide et à venir");
      if (end > now + MAX_YEARS * 366 * 86_400_000) throw new InputError(`La date de fin est limitée à ${MAX_YEARS} ans`);
      patch.expires_at = new Date(end).toISOString();
    } else throw new InputError("Réglage inconnu");
  }
  if (!Object.keys(patch).length) throw new InputError("Aucun réglage à enregistrer");
  return patch;
}
