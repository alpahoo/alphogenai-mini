import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const owner = "11111111-1111-4111-8111-111111111111", id = "22222222-2222-4222-8222-222222222222";
const mocks = vi.hoisted(() => ({ admin: vi.fn(), gate: vi.fn(), dispatch: vi.fn(), rpc: vi.fn(), sign: vi.fn(), signUpload: vi.fn(), row: vi.fn(), filters: [] as unknown[][] }));
vi.mock("@/app/api/admin/middleware", () => ({ requireAdmin: mocks.admin }));
vi.mock("@/lib/comfy/admin", () => ({ privateHeaders: { "Cache-Control": "private, no-store" }, runtimeGateState: mocks.gate, dispatchRun: mocks.dispatch }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({
  rpc: mocks.rpc,
  from: (table: string) => { const q = { select: () => q, eq: (...f: unknown[]) => { mocks.filters.push([table, ...f]); return q; }, is: () => q, maybeSingle: () => mocks.row(table) }; return q; },
  storage: { from: (bucket: string) => ({ createSignedUrl: (...a: unknown[]) => mocks.sign(bucket, ...a), createSignedUploadUrl: (...a: unknown[]) => mocks.signUpload(bucket, ...a) }) },
}) }));
import { GET as media } from "./media/route";
import { DELETE as cancel, GET as look } from "./runs/[id]/route";
import { POST as start } from "./runs/route";
import { POST as upload } from "./upload/route";

const file = (n: number, ext: string, who = owner) => `${who}/simplijutsu/3333333${n}-3333-4333-8333-333333333333.${ext}`;
const request = { mode: "things", clip: { path: file(1, "mp4"), start: 0, seconds: 5 }, pictures: [file(2, "png")], sentence: "the red mug", size: "768p", parts: 1, removeBackground: false, greenScreen: false };
const post = (route: typeof start, body: unknown) => route(new Request("https://x/", { method: "POST", body: JSON.stringify(body) }));
const context = (run = id) => ({ params: Promise.resolve({ id: run }) });
const anyRequest = new Request("https://x/");

beforeEach(() => {
  vi.clearAllMocks(); mocks.filters.length = 0; vi.stubEnv("COMFY_SIMPLIJUTSU_ENABLED", "true");
  mocks.admin.mockResolvedValue({ user: { id: owner, email: "a@example.com" } });
  mocks.gate.mockResolvedValue({ ready: true, blockers: [] });
  mocks.rpc.mockImplementation(async (name: string) => ({ data: name === "admit_simplijutsu_run" ? id : true, error: null }));
  mocks.sign.mockResolvedValue({ data: { signedUrl: "https://storage/x" }, error: null });
  mocks.signUpload.mockResolvedValue({ data: { token: "t" }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("Studio Remplacer routes", () => {
  it("answer administrators only", async () => {
    mocks.admin.mockResolvedValue({ response: new Response("{}", { status: 403 }) });
    for (const call of [post(start, { key: id, request }), post(upload, { mime: "video/mp4", size: 5 }), media(anyRequest), look(anyRequest, context()), cancel(anyRequest, context())]) expect((await call).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("start nothing while switched off, closed, or badly asked", async () => {
    vi.stubEnv("COMFY_SIMPLIJUTSU_ENABLED", "");
    expect((await post(start, { key: id, request })).status).toBe(503);
    expect((await post(upload, { mime: "video/mp4", size: 5 })).status).toBe(503);
    vi.stubEnv("COMFY_SIMPLIJUTSU_ENABLED", "true");
    for (const body of [null, {}, { key: "x", request }, { key: id }, { key: id, request: { ...request, size: "4k" } }]) expect((await post(start, body)).status).toBe(400);
    mocks.gate.mockResolvedValue({ ready: false, blockers: [{ code: "runtime_off" }, { code: "expired" }] });
    const closed = await post(start, { key: id, request });
    expect([closed.status, await closed.json()]).toEqual([409, { code: "not_installed", error: "Autorisation expirée : choisis une nouvelle date de fin." }]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("start one render with a deadline that follows the clip", async () => {
    const response = await post(start, { key: id, request });
    expect([response.status, await response.json()]).toEqual([202, { run_id: id }]);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc.mock.calls[0]).toEqual(["admit_simplijutsu_run", expect.objectContaining({ p_user: owner, p_key: id, p_prompt: "the red mug", p_deadline_seconds: 1220 })]);
    expect(mocks.dispatch).toHaveBeenCalledWith(id, "simplijutsu-video@1");
  });

  it("say when another render is going", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "ACTIVE_JOB" } });
    expect((await (await post(start, { key: id, request })).json()).code).toBe("busy");
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("close a render the engine may not have heard of", async () => {
    mocks.dispatch.mockRejectedValue(new Error("timeout"));
    const response = await post(start, { key: id, request });
    expect([response.status, (await response.json()).code]).toEqual([503, "host_timeout"]);
    expect(mocks.rpc).toHaveBeenLastCalledWith("cancel_simplijutsu_run", { p_run: id, p_user: owner });
  });

  it("follow only the administrator's own renders of this engine", async () => {
    mocks.row.mockResolvedValue({ data: { id, status: "running", progress: { part: 1, parts: 2, percent: 40 }, error_code: null, created_at: new Date(Date.now() - 5000).toISOString(), finished_at: null }, error: null });
    const run = await (await look(anyRequest, context())).json();
    expect(run).toMatchObject({ status: "running", progress: { part: 1 } });
    expect(run.elapsed_ms).toBeGreaterThanOrEqual(5000);
    expect(mocks.filters).toEqual(expect.arrayContaining([["comfy_runs", "user_id", owner], ["comfy_runs", "runtime", "simplijutsu-video@1"]]));
    mocks.row.mockResolvedValue({ data: null, error: null });
    expect((await look(anyRequest, context())).status).toBe(404);
    expect((await look(anyRequest, context("x"))).status).toBe(404);
    mocks.row.mockResolvedValue({ data: null, error: { message: "down" } });
    expect((await look(anyRequest, context())).status).toBe(503); // Not "lost": the page asks again.
  });

  it("cancel, or say it was too late", async () => {
    expect((await cancel(anyRequest, context())).status).toBe(200);
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect((await cancel(anyRequest, context())).status).toBe(409);
  });

  it("take files the engine can read, within the storage limit", async () => {
    const sent = await (await post(upload, { mime: "video/quicktime", size: 5 })).json();
    expect(sent.path).toMatch(new RegExp(`^${owner}/simplijutsu/[0-9a-f-]{36}\\.mov$`));
    expect((await post(upload, { mime: "text/html", size: 5 })).status).toBe(400);
    expect((await (await post(upload, { mime: "video/mp4", size: 61 * 1024 * 1024 })).json()).code).toBe("too_large");
  });

  it("show only the administrator's own files", async () => {
    const get = (query: string) => media(new Request(`https://x/?${query}`));
    expect((await get(`path=${file(1, "mp4")}`)).headers.get("location")).toBe("https://storage/x");
    for (const query of ["", "run=x", `path=${file(1, "mp4", id)}`, `path=${owner}/simplijutsu/../x.mp4`, `path=${owner}/modeljutsu/a.mp4`]) expect((await get(query)).status).toBe(404);
    mocks.row.mockImplementation(async (table: string) => ({ data: table === "comfy_runs" ? { id } : { storage_key: "k.mp4" } }));
    expect((await get(`run=${id}&download=1`)).status).toBe(302);
    expect(mocks.sign).toHaveBeenLastCalledWith("comfy-outputs", "k.mp4", 3600, { download: "alphogen-22222222.mp4" });
    mocks.row.mockResolvedValue({ data: null });
    expect((await get(`run=${id}`)).status).toBe(404);
  });
});
