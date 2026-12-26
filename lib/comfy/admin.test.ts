import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createServiceClient } from "@/lib/supabase/service";
import { pilotState, runtimeGateState } from "./admin";

vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));

const USER = "admin-1";
const future = () => new Date(Date.now() + 3_600_000).toISOString();

function mockGate(table: string, gate: Record<string, unknown>) {
  const update = vi.fn();
  const query = {
    select: vi.fn(() => query), eq: vi.fn(() => query),
    maybeSingle: vi.fn().mockResolvedValue({ data: gate, error: null }),
    single: vi.fn().mockResolvedValue({ data: gate, error: null }),
    update,
  };
  const from = vi.fn((t: string) => { expect(t).toBe(table); return query; });
  vi.mocked(createServiceClient).mockReturnValue({ from } as unknown as ReturnType<typeof createServiceClient>);
  return { update };
}

const mossGate = (budget: unknown, committed: unknown) => ({
  enabled: true, licence_confirmed_at: "2026-11-09T00:00:00Z", allowed_user_id: USER, expires_at: future(),
  remaining_runs: 1, budget_usd: budget, committed_usd: committed, reserve_usd: 0.2,
});

describe("runtimeGateState readiness", () => {
  const env = { ...process.env };
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.COMFY_MOSS_ENABLED = "true";
    process.env.COMFY_DISPATCH_URL = "https://dispatch.example.com";
    process.env.COMFY_DISPATCH_SECRET = "secret";
  });
  afterEach(() => { process.env = { ...env }; });

  it("follows the spending without blocking, even past the former budget", async () => {
    mockGate("comfy_runtime_gates", mossGate("0.60", "0.80"));
    const s = await runtimeGateState(USER, "moss-image@1", "COMFY_MOSS_ENABLED");
    expect(s.ready).toBe(true);
    expect(s.allowance).toMatchObject({ remaining_runs: 1, committed_usd: 0.8 });
  });
  it("needs a run left unless runs are unlimited; the end date always applies", async () => {
    const codes = async (row: Record<string, unknown>) => {
      mockGate("comfy_runtime_gates", { ...mossGate(1, 0), remaining_runs: 0, ...row });
      return (await runtimeGateState(USER, "moss-image@1", "COMFY_MOSS_ENABLED")).blockers.map(b => b.code);
    };
    expect(await codes({ unlimited_runs: false })).toEqual(["no_runs_left"]);
    expect(await codes({ unlimited_runs: true })).toEqual([]);
    expect(await codes({ unlimited_runs: true, expires_at: "2026-12-21T00:00:00Z" })).toEqual(["expired"]);
  });
  it("returns the per-run reservation read from the gate row", async () => {
    mockGate("comfy_runtime_gates", { ...mossGate(1.05, 0.6), reserve_usd: "0.45" });
    expect((await runtimeGateState(USER, "moss-image@1", "COMFY_MOSS_ENABLED")).reservation_usd).toBe(0.45);
  });
  it("only reads the gate: reservations are never rewritten", async () => {
    const { update } = mockGate("comfy_runtime_gates", mossGate(0.6, 0.4));
    await runtimeGateState(USER, "moss-image@1", "COMFY_MOSS_ENABLED");
    expect(update).not.toHaveBeenCalled();
  });
});

describe("pilotState (H3) readiness", () => {
  const env = { ...process.env };
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.COMFY_ADMIN_ENABLED = "true";
    process.env.COMFY_DISPATCH_URL = "https://dispatch.example.com";
    process.env.COMFY_DISPATCH_SECRET = "secret";
  });
  afterEach(() => { process.env = { ...env }; });
  const h3Gate = (budget: number, committed: number) => ({
    enabled: true, rights_confirmed_at: "2026-11-08T00:00:00Z", allowed_user_id: USER, expires_at: future(),
    remaining_runs: 1, budget_usd: budget, committed_usd: committed,
  });
  it("is ready with a run left", async () => {
    mockGate("comfy_admin_gate", h3Gate(2.25, 1.5));
    expect((await pilotState(USER)).ready).toBe(true);
  });
  it("returns the H3 per-run reservation mirrored from SQL (0.75)", async () => {
    mockGate("comfy_admin_gate", h3Gate(2.25, 1.5));
    expect((await pilotState(USER)).reservation_usd).toBe(0.75);
  });
  it("follows the spending without blocking, and accepts unlimited runs", async () => {
    mockGate("comfy_admin_gate", { ...h3Gate(2.25, 9), remaining_runs: 0, unlimited_runs: true });
    expect((await pilotState(USER)).ready).toBe(true);
    mockGate("comfy_admin_gate", { ...h3Gate(2.25, 0), remaining_runs: 0, unlimited_runs: false });
    expect((await pilotState(USER)).blockers.map(b => b.code)).toEqual(["no_runs_left"]);
  });
  it("explains the current production lock (gate off, expired, no runs) without user ids", async () => {
    // Snapshot of the real H3 gate on 2026-11-20 (read-only): the 3 pilot runs reserved the whole 2.25.
    mockGate("comfy_admin_gate", { ...h3Gate(2.25, 2.25), enabled: false, remaining_runs: 0, expires_at: "2026-11-09T00:05:10Z" });
    const st = await pilotState(USER);
    expect(st.ready).toBe(false);
    expect(st.blockers.map(b => b.code)).toEqual(["gate_disabled", "expired", "no_runs_left"]);
    expect(st.reason).toBe("GPU authorization is off.");
    expect(st.blockers.find(b => b.code === "expired")?.message).toContain("2026-11-09");
    expect(JSON.stringify(st.blockers)).not.toContain(USER);
  });
  it("names server switches without exposing their values", async () => {
    delete process.env.COMFY_ADMIN_ENABLED; delete process.env.COMFY_DISPATCH_SECRET;
    mockGate("comfy_admin_gate", h3Gate(2.25, 1.5));
    const st = await pilotState(USER);
    expect(st.blockers.map(b => b.code)).toEqual(["runtime_off", "executor_unconfigured"]);
    expect(JSON.stringify(st)).not.toContain("dispatch.example.com");
  });
  it("has no blocker when ready", async () => {
    mockGate("comfy_admin_gate", h3Gate(2.25, 1.5));
    expect((await pilotState(USER)).blockers).toEqual([]);
  });
});
