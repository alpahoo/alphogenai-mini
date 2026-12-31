"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { groupRenders, type RenderItem, type Seen } from "@/lib/renders";

const KEY = "alphogen.renders.seen";
const BUSY_MS = 15_000, QUIET_MS = 60_000;

/** The first visit starts from now: old renders are not all "to look at". */
function readSeen(): Seen {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved && typeof saved.since === "string" && Array.isArray(saved.ids)) return saved;
  } catch { /* starts again from now */ }
  const seen = { since: new Date().toISOString(), ids: [] };
  saveSeen(seen);
  return seen;
}
function saveSeen(seen: Seen) { try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch { /* kept in memory */ } }

/** Follows every render, from any screen. */
export function useRenders(pathname: string) {
  const [items, setItems] = useState<RenderItem[] | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [failed, setFailed] = useState(false);
  const [seen, setSeen] = useState<Seen | null>(null);
  useEffect(() => setSeen(readSeen()), []);

  const onTakePage = pathname === "/admin/single-take";
  const refresh = useCallback(async (): Promise<boolean> => {
    try {
      const read = async () => {
        const res = await fetch("/api/admin/renders", { cache: "no-store" });
        if (!res.ok) throw new Error();
        return await res.json() as { items: RenderItem[]; missing: string[] };
      };
      let list = await read();
      // A take only ends when somebody asks the provider (free). Its own page already does.
      const take = onTakePage ? undefined : list.items.find((r) => r.source === "take" && r.state === "running");
      if (take) {
        const asked = await fetch("/api/admin/single-take", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "poll", id: take.id }) }).catch(() => null);
        const status = asked?.ok ? (await asked.json().catch(() => null))?.take?.status : null;
        if (status && status !== "submitting" && status !== "processing") list = await read();
      }
      setItems(list.items); setMissing(list.missing ?? []); setFailed(false);
      return list.items.some((r) => r.state === "running");
    } catch { setFailed(true); return false; }
  }, [onTakePage]);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      clearTimeout(timer);
      const busy = document.hidden ? false : await refresh();
      if (!stopped) timer = setTimeout(tick, busy ? BUSY_MS : QUIET_MS);
    };
    const back = () => { if (!document.hidden) void tick(); };
    void tick();
    document.addEventListener("visibilitychange", back);
    return () => { stopped = true; clearTimeout(timer); document.removeEventListener("visibilitychange", back); };
  }, [refresh, pathname]);

  const groups = useMemo(() => groupRenders(items ?? [], seen ?? { since: new Date().toISOString(), ids: [] }), [items, seen]);
  const update = (next: Seen) => { setSeen(next); saveSeen(next); };
  return {
    groups, missing, failed, loading: items === null && !failed, refresh,
    markSeen: (id: string) => { if (seen && !seen.ids.includes(id)) update({ ...seen, ids: [...seen.ids, id].slice(-200) }); },
    markAllSeen: () => update({ since: new Date().toISOString(), ids: [] }),
  };
}
export type Renders = ReturnType<typeof useRenders>;
