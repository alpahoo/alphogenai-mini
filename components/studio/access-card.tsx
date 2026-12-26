"use client";

import { useCallback, useEffect, useState } from "react";
import type { EngineAccess } from "@/lib/comfy/access";
import { ACCESS_ENGINES, type AccessSlug } from "@/lib/comfy/access-engines";

const field = "mt-2 w-full rounded-xl border border-border/60 bg-background px-3 py-2 disabled:opacity-50";
const usd = (value: number) => value.toLocaleString("fr-FR", { style: "currency", currency: "USD" });

/** Access settings and estimated spending of one engine. `refresh` changes when a run is reserved. */
export function AccessCard({ engine, refresh, onSaved }: { engine: AccessSlug; refresh: string; onSaved?: () => void }) {
  const url = `/api/admin/comfy/access?template=${engine}`;
  const [access, setAccess] = useState<EngineAccess | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [expiresOn, setExpiresOn] = useState("");
  const [runs, setRuns] = useState("");
  const [unlimited, setUnlimited] = useState(false);
  const [alertUsd, setAlertUsd] = useState("");

  const fillForm = useCallback((a: EngineAccess) => {
    setExpiresOn(a.expires_at?.slice(0, 10) ?? ""); setRuns(String(a.remaining_runs));
    setUnlimited(a.unlimited_runs); setAlertUsd(a.monthly_alert_usd === null ? "" : String(a.monthly_alert_usd));
  }, []);
  const load = useCallback(async (fill: boolean) => {
    try {
      const response = await fetch(url, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setAccess(data); if (fill) fillForm(data);
    } catch (error) { if (fill) setMessage(error instanceof Error && error.message ? error.message : "Réglages indisponibles"); }
  }, [fillForm, url]);

  useEffect(() => { void load(true); }, [load, refresh]);
  // Live follow-up: every 5 s during a render, every 60 s otherwise; never overwrites what is being typed.
  const running = access?.spend.running ?? false;
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === "visible") void load(false); }, running ? 5_000 : 60_000);
    return () => clearInterval(timer);
  }, [load, running]);

  const save = async (patch: Record<string, unknown>) => {
    setSaving(true); setMessage("");
    try {
      const response = await fetch(url, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setAccess(data); fillForm(data); setMessage("Réglages enregistrés."); onSaved?.();
    } catch (error) { setMessage(error instanceof Error && error.message ? error.message : "Enregistrement impossible"); }
    finally { setSaving(false); }
  };
  const saveForm = () => {
    if (!access) return;
    const patch: Record<string, unknown> = {};
    const threshold = alertUsd.trim() === "" ? null : Number(alertUsd);
    if (expiresOn !== (access.expires_at?.slice(0, 10) ?? "")) patch.expires_on = expiresOn;
    if (unlimited !== access.unlimited_runs) patch.unlimited_runs = unlimited;
    if (!unlimited && runs !== String(access.remaining_runs)) patch.remaining_runs = runs.trim() === "" ? null : Number(runs);
    if (threshold !== access.monthly_alert_usd) patch.monthly_alert_usd = threshold;
    if (!Object.keys(patch).length) { setMessage("Aucun changement à enregistrer."); return; }
    void save(patch);
  };

  return (
    <section className="space-y-5 rounded-2xl border border-border/60 bg-card/30 p-5 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-medium">{ACCESS_ENGINES[engine].label} : dépenses et accès</h2>
        {access && <button type="button" disabled={saving} onClick={() => void save({ enabled: !access.enabled })} className="rounded-xl border border-border/60 px-3 py-1.5 hover:bg-muted/40 disabled:opacity-50">{access.enabled ? "Mettre les rendus en pause" : "Réactiver les rendus"}</button>}
      </div>
      {access && <>
        {!(Date.parse(access.expires_at ?? "") > Date.now()) && <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-200">Autorisation expirée : choisis une nouvelle date de fin, puis enregistre.</p>}
        {access.alert && <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-amber-700 dark:text-amber-200">Seuil d&apos;alerte atteint : {usd(access.spend.month_usd)} ce mois-ci, pour un seuil de {usd(access.monthly_alert_usd ?? 0)}. Les rendus ne sont pas bloqués.</p>}
        <dl className="grid gap-4 sm:grid-cols-3">
          {([["Aujourd'hui", access.spend.today_usd], ["Ce mois-ci", access.spend.month_usd], ["Mois dernier", access.spend.previous_month_usd]] as const).map(([label, value]) =>
            <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 text-xl font-semibold tabular-nums">{usd(value)}</dd></div>)}
        </dl>
        <p className="text-xs text-muted-foreground">{access.spend.running ? "Rendu en cours, montant mis à jour toutes les 5 secondes. " : ""}{access.spend.month_runs} rendu{access.spend.month_runs > 1 ? "s" : ""} ce mois-ci. Montants estimés d&apos;après le temps de calcul ; la facture Modal fait foi.</p>
        <div className="grid gap-4 sm:grid-cols-3">
          <label>Date de fin<input type="date" value={expiresOn} onChange={event => setExpiresOn(event.target.value)} className={`${field} dark:[color-scheme:dark]`} /></label>
          <div><label>Rendus restants<input type="number" min={0} max={10000} value={runs} disabled={unlimited} onChange={event => setRuns(event.target.value)} className={field} /></label>
            <label className="mt-2 flex items-center gap-2 text-muted-foreground"><input type="checkbox" checked={unlimited} onChange={event => setUnlimited(event.target.checked)} />Sans limite</label></div>
          <label>Alerte mensuelle ($)<input type="number" min={1} value={alertUsd} placeholder="Aucune" onChange={event => setAlertUsd(event.target.value)} className={field} /><span className="mt-1 block text-xs text-muted-foreground">Un e-mail par mois, sans bloquer les rendus. Vide : pas d&apos;alerte.</span></label>
        </div>
        <button type="button" disabled={saving} onClick={saveForm} className="rounded-xl border border-border/60 px-4 py-2 font-medium hover:bg-muted/40 disabled:opacity-50">Enregistrer les réglages</button>
      </>}
      {message && <p role="status" className="text-muted-foreground">{message}</p>}
    </section>
  );
}
