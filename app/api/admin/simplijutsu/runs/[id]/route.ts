import { requireAdmin } from "@/app/api/admin/middleware";
import { SIMPLIJUTSU_RUNTIME, type RunView } from "@/lib/simplijutsu/config";
import { UUID, answer, refuse } from "@/lib/simplijutsu/server";
import { TOMBSTONE_FILTER } from "@/lib/comfy/tombstone";
import { createServiceClient } from "@/lib/supabase/service";

type Context = { params: Promise<{ id: string }> };
const unknown = () => refuse(404, "lost", "Rendu introuvable");

/** Where one of the administrator's own renders is. */
export async function GET(_req: Request, { params }: Context) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  const { id } = await params; if (!UUID.test(id)) return unknown();
  const db = createServiceClient();
  const { error: expiry } = await db.rpc("expire_comfy_admin_run", { p_run: id, p_user: auth.user.id });
  const { data, error } = await db.from("comfy_runs").select("id,status,progress,error_code,created_at,finished_at")
    .eq("id", id).eq("user_id", auth.user.id).eq("runtime", SIMPLIJUTSU_RUNTIME).is(TOMBSTONE_FILTER, null).maybeSingle();
  if (expiry || error) return refuse(503, "host_timeout", "Suivi indisponible");
  if (!data) return unknown();
  const { finished_at, ...run } = data;
  return answer({ ...run, elapsed_ms: Math.max(0, (finished_at ? Date.parse(finished_at) : Date.now()) - Date.parse(run.created_at)) } as RunView);
}

/** Cancel. The engine sees it within a few seconds and frees the GPU; the seconds already used are counted. */
export async function DELETE(_req: Request, { params }: Context) {
  const auth = await requireAdmin(); if (auth.response) return auth.response;
  const { id } = await params; if (!UUID.test(id)) return unknown();
  const { data, error } = await createServiceClient().rpc("cancel_simplijutsu_run", { p_run: id, p_user: auth.user.id });
  if (error) return refuse(503, "host_timeout", "Annulation indisponible");
  return data === true ? answer({ cancelled: true }) : refuse(409, "failed", "Ce rendu n'est plus en cours");
}
