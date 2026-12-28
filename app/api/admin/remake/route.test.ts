import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const owner = "11111111-1111-4111-8111-111111111111", id = "22222222-2222-4222-8222-222222222222", pic = (n: number) => `3333333${n}-3333-4333-8333-333333333333`;
const at = (name: string) => `${owner}/remake/${id}/${name}`;
const mocks = vi.hoisted(() => ({ admin: vi.fn(), gate: vi.fn(), dispatch: vi.fn(), rpc: vi.fn(), rows: [] as Record<string, unknown>[], store: { createProject: vi.fn(), describeProject: vi.fn(), loadProject: vi.fn(), prepareProject: vi.fn(), projectView: vi.fn(async () => ({ id: "view" })), refreshImage: vi.fn(), saveScene: vi.fn(), startPaintings: vi.fn() } }));
vi.mock("@/app/api/admin/middleware", () => ({ requireAdmin: mocks.admin }));
vi.mock("@/lib/comfy/admin", () => ({ privateHeaders: {}, runtimeGateState: mocks.gate, dispatchRun: mocks.dispatch, dispatchTarget: () => ({}) }));
vi.mock("@/lib/remake/store", async original => ({ ...(await original<object>()), ...mocks.store }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => ({
  rpc: mocks.rpc,
  from: () => { const q = { select: () => q, eq: () => q, limit: async () => ({ data: mocks.rows, error: null }), in: (column: string, values: unknown[]) => column === "id" ? Promise.resolve({ data: mocks.rows.filter(r => values.includes(r.id)), error: null }) : q }; return q; },
}) }));
import { buildVideoPrompt } from "@/lib/remake/config";
import { NotFoundError } from "@/lib/remake/store";
import { POST } from "./route";

const scene = { replaced: "the man", character: "a woman", outfit: "a coat", remove: "hat", setting: "a park", action: "walks", sound: "", keyframes: [{ frame: 74, pose: "profile" }, { frame: 216, pose: "facing" }] };
const project = { id, user_id: owner, status: "ready", media: { clip: at("clip.mp4"), full: at("full.mp4"), sheet: at("sheet.jpg"), photos: [at("p.png")], frames: 243, width: 480, height: 832, cuts: [] } };
const post = async (body: unknown) => { const r = await POST(new Request("https://x/api/admin/remake", { method: "POST", body: JSON.stringify(body) })); return { status: r.status, body: await r.json() }; };
const render = (extra = {}) => post({ action: "render", id, key: pic(9), image_ids: [pic(2), pic(1)], prompt: buildVideoPrompt(scene, { frames: 243 }), seed: 0, ...extra });

beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv("COMFY_REMAKE_ENABLED", "true");
  mocks.admin.mockResolvedValue({ user: { id: owner, email: "a@example.com" } });
  mocks.gate.mockResolvedValue({ ready: true, blockers: [] });
  mocks.store.loadProject.mockResolvedValue(project);
  mocks.rpc.mockResolvedValue({ data: "run-1", error: null });
  mocks.rows = [{ id: pic(1), frame: 74, path: at("a.png"), status: "ready" }, { id: pic(2), frame: 216, path: at("b.png"), status: "ready" }, { id: pic(3), frame: 100, path: null, status: "processing" }];
});
afterEach(() => vi.unstubAllEnvs());

describe("Remake route", () => {
  it("is closed to others and when switched off", async () => {
    mocks.admin.mockResolvedValueOnce({ response: new Response("{}", { status: 403 }) });
    expect((await post({ action: "render", id })).status).toBe(403);
    vi.stubEnv("COMFY_REMAKE_ENABLED", "false");
    expect((await render()).status).toBe(503);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("asks for consent and for the administrator's own files", async () => {
    const good = { action: "create", id, source: `${owner}/modeljutsu/a.mp4`, photos: [`${owner}/modeljutsu/b.png`], consent: true };
    for (const change of [{ consent: false }, { source: "other/modeljutsu/a.mp4" }, { source: `${owner}/modeljutsu/a.png` }, { photos: [] }, { photos: [`${owner}/modeljutsu/../x.png`] }]) expect((await post({ ...good, ...change })).status).toBe(400);
    expect(mocks.store.createProject).not.toHaveBeenCalled();
    mocks.store.loadProject.mockResolvedValueOnce({ ...project, status: "preparing" });
    expect((await post(good)).status).toBe(200);
    expect(mocks.store.prepareProject).toHaveBeenCalledOnce();
  });
  it("asks one picture only when the texts are complete and the engine is open", async () => {
    const one = { image_id: pic(5), frame: 74 }, ask = { action: "paint", id, pictures: [one], provider: "metaso", scene };
    expect((await post({ ...ask, provider: "other" })).status).toBe(400);
    for (const pictures of [undefined, [], [{ ...one, frame: 75 }], [{ ...one, image_id: "x" }], [one, { image_id: pic(6), frame: 216 }]]) expect((await post({ ...ask, pictures })).status).toBe(400);
    expect((await post({ ...ask, scene: { ...scene, action: "" } })).body.error).toContain("ce qui se passe");
    mocks.gate.mockResolvedValueOnce({ ready: false, blockers: [{ code: "expired" }] });
    expect((await post(ask)).body.error).toContain("expirée");
    expect(mocks.store.startPaintings).not.toHaveBeenCalled();
    expect((await post(ask)).status).toBe(200);
    expect(mocks.store.startPaintings.mock.calls[0][2]).toMatchObject({ provider: "metaso", wanted: [{ id: pic(5), keyframe: { frame: 74 } }] });
  });
  it("keeps our own GPU closed until it is switched on, then takes every key frame at once", async () => {
    const ask = { action: "paint", id, provider: "modal", scene, pictures: [{ image_id: pic(5), frame: 74 }, { image_id: pic(6), frame: 216 }] };
    expect((await post(ask)).status).toBe(503);
    expect(mocks.store.startPaintings).not.toHaveBeenCalled();
    vi.stubEnv("REMAKE_MODAL_IMAGES_ENABLED", "true");
    expect((await post({ ...ask, pictures: [ask.pictures[0], ask.pictures[0]] })).status).toBe(400);
    expect((await post(ask)).status).toBe(200);
    expect(mocks.store.startPaintings.mock.calls[0][2].wanted).toHaveLength(2);
  });
  it("starts a render from the approved pictures, in the order of the video", async () => {
    expect(await render()).toEqual({ status: 202, body: { run_id: "run-1", dispatched: true } });
    const [name, args] = mocks.rpc.mock.calls[0];
    expect(name).toBe("admit_viggle_remake_run");
    expect(JSON.parse(args.p_params.painted_json).map((i: { frame: number }) => i.frame)).toEqual([74, 216]);
    mocks.dispatch.mockRejectedValueOnce(new Error("down"));
    expect((await render()).body.dispatched).toBe(false);
  });
  it("refuses unfinished, missing or foreign pictures before any reservation", async () => {
    for (const image_ids of [[], [pic(1), pic(3)], [pic(1), pic(8)], ["x"]]) expect((await render({ image_ids })).status).toBe(400);
    expect((await render({ prompt: "swap" })).status).toBe(400);
    mocks.store.loadProject.mockRejectedValueOnce(new NotFoundError("Projet introuvable"));
    expect((await render()).status).toBe(404);
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "ACTIVE_JOB" } });
    expect((await render()).body.error).toContain("déjà en cours");
  });
  it("never shows an internal error", async () => {
    mocks.store.loadProject.mockRejectedValueOnce(new Error("secret detail"));
    expect((await render()).body.error).not.toContain("secret");
  });
});
