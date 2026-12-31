import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";
import { requireAdmin } from "@/app/api/admin/middleware";
import { createServiceClient } from "@/lib/supabase/service";
vi.mock("@/app/api/admin/middleware", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

let calls: string[] = [];
let broken: string | null = null;
const at = (n: number) => `2026-12-31T10:0${n}:00Z`;
const DATA: Record<string, unknown[]> = {
  comfy_runs: [{ id: "c", status: "done", error_code: null, runtime: "simplijutsu-video@1", progress: null, params_effective: {}, created_at: at(1), finished_at: at(2) }],
  single_takes: [{ id: "t", status: "ready", seconds: 15, resolution: "480p", cents: 75, billed_cents: 80, error_message: null, created_at: at(3), updated_at: at(4), inputs: { scene: "S", image_url: "https://private.test/a.png" } }],
  podcast_multishot_runs: [],
  jobs: [{ id: "j", status: "done", prompt: "P", engine_used: null, error_message: null, created_at: at(0), updated_at: at(0) }],
};
beforeEach(() => {
  calls = []; broken = null;
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(createServiceClient).mockReset();
  vi.mocked(requireAdmin).mockResolvedValue({ user: { id: "owner", email: "admin@example.com" } });
  vi.mocked(createServiceClient).mockReturnValue({
    rpc: () => Promise.resolve({ error: null }),
    from: (table: string) => {
      const q: Record<string, unknown> = {
        lte: () => Promise.resolve({ data: [], error: null }),
        limit: () => Promise.resolve(table === broken ? { data: null, error: { message: "down" } } : { data: DATA[table], error: null }),
        eq: (k: string, v: string) => { calls.push(`${table}.${k}=${v}`); return q; },
        or: (f: string) => { calls.push(`${table}|${f}`); return q; },
        is: (k: string) => { calls.push(`${table}.${k}=null`); return q; },
      };
      for (const same of ["select", "in", "order"]) q[same] = () => q;
      // Nothing may be written from here.
      for (const write of ["insert", "update", "delete", "upsert"]) q[write] = () => { throw new Error(`${write} on ${table}`); };
      return q;
    },
  } as unknown as ReturnType<typeof createServiceClient>);
});

describe("every render in one list", () => {
  it("denies non-admins before any query", async () => {
    vi.mocked(requireAdmin).mockResolvedValue({ response: new Response("Denied", { status: 403 }) as never });
    expect((await GET()).status).toBe(403);
    expect(createServiceClient).not.toHaveBeenCalled();
  });
  it("reads only the caller's rows, newest first, without the files", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.items.map((i: { id: string }) => i.id)).toEqual(["t", "c", "j"]);
    expect(body.missing).toEqual([]);
    for (const table of Object.keys(DATA)) expect(calls).toContain(`${table}.user_id=owner`);
    expect(calls).toContain("comfy_runs.params_effective->>deleted_at=null");
    expect(calls).toContain("jobs|engine_used.is.null,engine_used.not.like.comfy*");
    expect(JSON.stringify(body)).not.toContain("https://");
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
  it("names the source that cannot be read, and still shows the others", async () => {
    broken = "single_takes";
    const body = await (await GET()).json();
    expect(body.missing).toEqual(["plan unique"]);
    expect(body.items).toHaveLength(2);
  });
});
