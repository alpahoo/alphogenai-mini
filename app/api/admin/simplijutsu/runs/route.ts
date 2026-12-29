import { requireAdmin } from "@/app/api/admin/middleware";
import { dispatchRun, runtimeGateState } from "@/lib/comfy/admin";
import { resolveSimplijutsu } from "@/lib/comfy/simplijutsu";
import { InputError } from "@/lib/comfy/template";
import { screenPrompt } from "@/lib/content-policy";
import { SIMPLIJUTSU_RUNTIME } from "@/lib/simplijutsu/config";
import { UUID, answer, closedText, refuse, simplijutsuEnabled, switchedOff } from "@/lib/simplijutsu/server";
import { createServiceClient } from "@/lib/supabase/service";

/** Reserves and starts ONE render. The same key never starts a second one. */
export async function POST(req: Request) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  if (!simplijutsuEnabled()) return switchedOff();
  const text = await req.text();
  if (text.length > 16_384) return refuse(413, "failed", "Demande trop longue");
  let body: Record<string, unknown> | null = null;
  try { body = JSON.parse(text) as Record<string, unknown>; } catch { /* refused below */ }
  if (typeof body?.key !== "string" || !UUID.test(body.key)) return refuse(400, "failed", "Demande invalide");
  let run: ReturnType<typeof resolveSimplijutsu>;
  try { run = resolveSimplijutsu(body.request, auth.user.id); }
  catch (error) { return refuse(400, "failed", error instanceof InputError ? error.message : "Demande invalide"); }
  if (screenPrompt(run.params.prompt).blocked) return refuse(400, "failed", "Cette description ne respecte pas les règles de contenu du site.");
  try {
    const state = await runtimeGateState(auth.user.id, SIMPLIJUTSU_RUNTIME, "COMFY_SIMPLIJUTSU_ENABLED");
    if (!state.ready) return refuse(409, "not_installed", closedText(state.blockers));
    const db = createServiceClient();
    const { data: runId, error } = await db.rpc("admit_simplijutsu_run", {
      p_user: auth.user.id, p_key: body.key, p_prompt: run.params.prompt, p_params: run.params, p_graph: run.graph, p_hash: run.hash, p_deadline_seconds: run.deadline,
    });
    if (error || !runId) return error?.message.includes("ACTIVE_JOB")
      ? refuse(409, "busy", "Un seul rendu à la fois sur le compte, tous moteurs confondus.")
      : refuse(409, "not_installed", "Rendu refusé : vérifie l'autorisation et le nombre de rendus restants.");
    try { await dispatchRun(runId as string, SIMPLIJUTSU_RUNTIME); }
    catch {
      // Unclear whether the engine heard: closing the run makes it refuse the work, or stop it if it has begun.
      const { data: closed } = await db.rpc("cancel_simplijutsu_run", { p_run: runId, p_user: auth.user.id });
      if (closed === true) return refuse(503, "host_timeout", "Le moteur n'a pas répondu. Le rendu a été annulé.");
    }
    return answer({ run_id: runId }, 202);
  } catch { return refuse(503, "host_timeout", "Le studio n'a pas pu joindre la base. Regarde l'historique avant de relancer."); }
}
