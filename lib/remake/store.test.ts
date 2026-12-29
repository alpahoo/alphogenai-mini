import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/comfy/admin", () => ({ dispatchTarget: () => ({ url: "https://modal.example.com", secret: "s" }) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
import sharp from "sharp";
import { describeProject, refreshImage, startPaintings, type ImageRow, type ProjectRow } from "./store";

const a = "aaaaaaaa-0000-4000-8000-000000000001", b = "bbbbbbbb-0000-4000-8000-000000000002";
const scene = { replaced: "the man", character: "a woman", outfit: "a coat", remove: "", setting: "a park", action: "walks", sound: "", keyframes: [] };
const project = { id: "p", user_id: "o", status: "ready", media: { clip: "o/c", full: "o/f", sheet: "o/s", photos: ["o/1.png"], frames: 243, width: 480, height: 832, cuts: [] } } as unknown as ProjectRow;
const wanted = [{ id: a, keyframe: { frame: 74, pose: "profile" } }, { id: b, keyframe: { frame: 216, pose: "facing" } }];
const inserted: unknown[] = [], updates: Record<string, unknown>[] = [];
const query = () => { const q = { select: () => q, eq: () => q, in: () => q, insert: async (rows: unknown[]) => { inserted.push(...rows); return { error: null }; }, update: (patch: Record<string, unknown>) => { updates.push(patch); return q; }, then: (done: (v: unknown) => void) => done({ error: null, count: 2 }) }; return q; };
const db = { from: query } as never;
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const row = { id: a, project_id: "p", user_id: "o", provider: "modal", status: "processing", task_id: "fc-1", created_at: new Date().toISOString(), updated_at: new Date().toISOString() } as ImageRow;

beforeEach(() => { inserted.length = updates.length = 0; fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("pictures on our own Modal GPU", () => {
  it("starts the GPU once for every picture", async () => {
    fetchMock.mockImplementation(async (url: string) => json(url.endsWith("/paint") ? { task_id: "fc-1" } : { path: "o/remake/p/frame.png" }));
    await startPaintings(db, project, { wanted, provider: "modal", scene });
    const paints = fetchMock.mock.calls.filter(([url]) => url.endsWith("/media/paint"));
    expect(paints).toHaveLength(1);
    expect(JSON.parse(paints[0][1].body).pictures).toMatchObject([{ id: a, seed: 0xaaaaaaaa }, { id: b, seed: 0xbbbbbbbb }]);
    expect([inserted.length, updates]).toEqual([2, [{ status: "processing", task_id: "fc-1" }]]);
  });
  it("tells a refusal from an unclear answer and never sends twice", async () => {
    for (const [answer, status] of [[() => json({ detail: "PHOTO_SIZE_NOT_SUPPORTED" }, 422), "failed"], [() => json({}, 500), "uncertain"], [() => { throw new Error("timeout"); }, "uncertain"]] as const) {
      updates.length = 0; fetchMock.mockReset();
      fetchMock.mockImplementation(async (url: string) => url.endsWith("/paint") ? answer() : json({ path: "f" }));
      await startPaintings(db, project, { wanted, provider: "modal", scene });
      expect(updates[0].status).toBe(status);
      expect(fetchMock.mock.calls.filter(([url]) => url.endsWith("/paint"))).toHaveLength(1);
    }
  });
  it("shares the GPU time between the pictures of a launch, even when it failed", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "ready", pictures: { [a]: { path: "o/x.png", alignment: { state: "ok" } } }, seconds: 90 }));
    await refreshImage(db, row);
    fetchMock.mockResolvedValueOnce(json({ status: "failed", error: "GPU_EXECUTION_TIMEOUT", seconds: 600 }));
    await refreshImage(db, row);
    expect(updates).toEqual([{ status: "ready", path: "o/x.png", alignment: { state: "ok" }, gpu_seconds: 45 }, { status: "failed", gpu_seconds: 300, error_message: expect.stringContaining("10 minutes") }]);
  });
  it("waits while it is running or when the answer is unclear", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "processing" })).mockResolvedValueOnce(json({}, 422));
    await refreshImage(db, row); await refreshImage(db, row);
    expect(updates).toEqual([]);
  });
});

describe("automatic description", () => {
  it("sends light pictures: the gateway refuses more than 1 MB", async () => {
    vi.stubEnv("RESEARCH_LLM_GATEWAY_URL", "https://llm.example.com"); vi.stubEnv("RESEARCH_LLM_SERVICE_TOKEN", "t");
    const photo = await sharp({ create: { width: 900, height: 1150, channels: 3, background: "#888", noise: { type: "gaussian", mean: 128, sigma: 12 } } }).png().toBuffer();
    expect(photo.length).toBeGreaterThan(1_000_000);
    const storage = { from: () => ({ download: async () => ({ data: new Blob([new Uint8Array(photo)]), error: null }) }) };
    fetchMock.mockResolvedValueOnce(json({ choices: [{ message: { content: JSON.stringify(scene) } }] }));
    const twoPhotos = { ...project, media: { ...project.media, photos: ["o/1.png", "o/2.png"] } } as ProjectRow;
    await describeProject({ from: query, storage } as never, twoPhotos);
    const body = fetchMock.mock.calls[0][1].body as string;
    expect(body.length).toBeLessThan(1_000_000);
    expect(body.match(/data:image\/jpeg;base64,\/9j\//g)).toHaveLength(3);
    expect(body.match(/photo of the NEW character/g)).toHaveLength(2);
    vi.unstubAllEnvs();
  });
});
