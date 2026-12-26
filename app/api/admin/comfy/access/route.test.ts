import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireAdmin } from "@/app/api/admin/middleware";
import { sendSpendAlertEmail } from "@/lib/email";
import { createServiceClient } from "@/lib/supabase/service";
import { GET, PATCH } from "./route";

vi.mock("@/app/api/admin/middleware", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/email", () => ({ sendSpendAlertEmail: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

const OWNER = "admin-1";
let row: Record<string, unknown>, tables: string[], usageOf: unknown[];

/** One gate row behind the two filters the code relies on: account, and "alert not sent this month". */
function fakeDb() {
  const from = (table: string) => {
    tables.push(table);
    let patch: Record<string, unknown> | null = null, match = true;
    const query = {
      select: () => query, or: () => { match &&= row.alert_sent_month !== "2026-12"; return query; },
      update: (value: Record<string, unknown>) => { patch = value; return query; },
      eq: (key: string, value: unknown) => { if (key !== "runtime" && key !== "id") match &&= row[key] === value; return query; },
      maybeSingle: async () => ({ data: match ? { ...row } : null, error: null }),
      then: (done: (value: unknown) => unknown) => { if (match && patch) Object.assign(row, patch); return Promise.resolve({ data: match ? [{}] : [], error: null }).then(done); },
    };
    return query;
  };
  const usage = { month: "2026-12", today_seconds: 0, month_seconds: 20_000, previous_month_seconds: 0, month_runs: 40, running: 0 };
  vi.mocked(createServiceClient).mockReturnValue({ from, rpc: async (_name: string, args: { p_runtime: string }) => { usageOf.push(args.p_runtime); return { data: usage, error: null }; } } as never);
}
const get = (template = "modeljutsu") => GET(new Request(`http://x?template=${template}`));
const patch = (body: unknown, template = "modeljutsu") => PATCH(new Request(`http://x?template=${template}`, { method: "PATCH", body: JSON.stringify(body) }));

beforeEach(() => {
  tables = []; usageOf = [];
  vi.clearAllMocks(); vi.mocked(sendSpendAlertEmail).mockResolvedValue();
  row = { allowed_user_id: OWNER, enabled: true, expires_at: "2027-12-26T00:00:00Z", remaining_runs: 100, unlimited_runs: false, monthly_alert_usd: 50, alert_sent_month: null };
  vi.mocked(requireAdmin).mockResolvedValue({ user: { id: OWNER, email: "admin@example.com" } });
  fakeDb();
});

describe("engine access route", () => {
  it("shows the spending and e-mails the alert once a month", async () => {
    expect(await (await get()).json()).toMatchObject({ alert: true, spend: { month_usd: 52 } });
    await get();
    expect(sendSpendAlertEmail).toHaveBeenCalledTimes(1);
  });
  it("tries the e-mail again after a failure and still answers", async () => {
    vi.mocked(sendSpendAlertEmail).mockRejectedValueOnce(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await get()).status).toBe(200); expect(row.alert_sent_month).toBeNull();
    await get(); expect(row.alert_sent_month).toBe("2026-12");
  });
  it("saves the settings of the authorized account only", async () => {
    expect(await (await patch({ unlimited_runs: true })).json()).toMatchObject({ unlimited_runs: true });
    vi.mocked(requireAdmin).mockResolvedValue({ user: { id: "admin-2", email: "other@example.com" } });
    expect((await patch({ enabled: false })).status).toBe(403); expect((await get()).status).toBe(403);
    expect(row.enabled).toBe(true);
  });
  it.each([["minimax-h3", "comfy_admin_gate", "h3-video@1", "MiniMax H3", 32], ["moss-image", "comfy_runtime_gates", "moss-image@1", "MOSS", 30]] as const)(
    "%s uses its own gate, usage, price and alert", async (template, table, runtime, engine, month) => {
      row.monthly_alert_usd = 20;
      expect(await (await patch({ remaining_runs: 7 }, template)).json()).toMatchObject({ remaining_runs: 7, spend: { month_usd: month } });
      expect(new Set(tables)).toEqual(new Set([table])); expect(usageOf).toEqual([runtime]);
      expect(sendSpendAlertEmail).toHaveBeenCalledWith(expect.objectContaining({ engine, page: `/admin/studio?model=${template}` }));
    });
  it("refuses an unknown engine", async () => {
    expect((await get("other")).status).toBe(400); expect((await patch({ enabled: false }, "toString")).status).toBe(400);
    expect(tables).toEqual([]);
  });
  it("refuses another field", async () => { expect((await patch({ allowed_user_id: "admin-2" })).status).toBe(400); });
});
