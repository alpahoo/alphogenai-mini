import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { requireAdmin } from "../middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadAndUploadToR2 } from "@/lib/r2";
import { resetMuapiKeyCache } from "@/lib/happywan-muapi";
import { GET, POST } from "./route";

vi.mock("../middleware", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/r2", () => ({ downloadAndUploadToR2: vi.fn() }));

type Row = Record<string, unknown>;
const ADMIN = { id: "admin-1", email: "a@test" };
const ID = "11111111-1111-4111-8111-111111111111", ID2 = "22222222-2222-4222-8222-222222222222";
const API = "https://api.muapi.ai/api/v1";
let rows: Row[];
let updateError: unknown;

/** In-memory stand-in for the table, with the two unique rules of the migration. */
function fakeService() {
  return { from(table: string) {
    if (table !== "single_takes") throw new Error(`Unexpected table ${table}`);
    const filters: ((r: Row) => boolean)[] = [];
    let op = "select"; let payload: Row = {};
    const open = (r: Row) => r.status === "submitting" || r.status === "processing";
    const exec = () => {
      if (op === "insert") {
        if (rows.some((r) => r.id === payload.id || (r.user_id === payload.user_id && open(r) && open(payload)))) return { data: null, error: { code: "23505" } };
        const now = new Date().toISOString();
        rows.push({ request_id: null, billed_cents: null, status_url: null, video_url: null, error_message: null, created_at: now, updated_at: now, ...payload });
        return { data: null, error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") {
        if (updateError) return { data: null, error: updateError };
        hit.forEach((r) => Object.assign(r, { updated_at: new Date().toISOString() }, payload));
      }
      return { data: hit.map((r) => ({ ...r })), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b, limit: () => b, order: () => b,
      insert: (p: Row) => { op = "insert"; payload = p; return b; },
      update: (p: Row) => { op = "update"; payload = p; return b; },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b; },
      maybeSingle: async () => { const { data, error } = exec(); return { data: data?.[0] ?? null, error }; },
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve().then(exec).then(ok, ko),
    };
    return b;
  } };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const MODELS = ["happywan-image-to-video", "happywan-reference-to-video", "happywan-extend"];
let submits: Row[];
let quoted: Row[];
let cost: number;
let isTest: boolean;
let submitReply: () => Response | Promise<Response>;
let result: () => Response;
const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === `${API}/key/info`) return json({ is_test: isTest });
  const model = MODELS.find((m) => url === `${API}/${m}` || url === `${API}/models/${m}/estimate-cost`);
  if (model && url.endsWith("/estimate-cost")) { quoted.push({ model, ...JSON.parse(String(init?.body)) }); return json({ cost }); }
  if (model) { submits.push({ model, ...JSON.parse(String(init?.body)) }); return submitReply(); }
  if (url === `${API}/predictions/req-1/result`) return result();
  throw new Error(`Unexpected call: ${url}`);
});

const post = async (body: Row) => {
  const res = await POST({ json: async () => body } as never);
  return { status: res.status, body: await res.json() };
};
const form = {
  mode: "image", image_url: "https://cdn.test/v.png", scene: "VINCENT sits behind his desk.", offscreen: "", script: '0-15s: Vincent: "Bonsoir."',
  camera: "push_in", language: "fr", seconds: 15, resolution: "480p",
};
const start = (patch: Row = {}) => post({ action: "start", ...form, id: ID, confirm_cents: 75, ...patch });
const poll = (id = ID) => post({ action: "poll", id });
const old = (key: string, minutes: number) => { rows[0][key] = new Date(Date.now() - minutes * 60_000).toISOString(); };

beforeEach(() => {
  rows = []; submits = []; quoted = []; cost = 0.75; isTest = false; updateError = null;
  submitReply = () => json({ request_id: "req-1", status: "processing" });
  result = () => json({ status: "completed", outputs: ["https://cdn.muapi.ai/x.mp4"] });
  resetMuapiKeyCache();
  vi.stubEnv("SINGLE_TAKE_ENABLED", "true");
  vi.stubEnv("SINGLE_TAKE_MAX_CENTS", "");
  vi.stubEnv("MUAPI_API_KEY", "key");
  vi.stubGlobal("fetch", fakeFetch);
  vi.mocked(requireAdmin).mockResolvedValue({ user: ADMIN } as never);
  vi.mocked(createServiceClient).mockImplementation(() => fakeService() as never);
  vi.mocked(downloadAndUploadToR2).mockReset().mockImplementation(async (_u, key) => `https://r2.test/${key}`);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("who may use it", () => {
  it("is refused to anyone who is not an admin", async () => {
    vi.mocked(requireAdmin).mockResolvedValue({ response: NextResponse.json({}, { status: 403 }) } as never);
    expect((await start()).status).toBe(403);
    expect((await GET({} as never)).status).toBe(403);
    expect(submits).toHaveLength(0);
  });
  it("is off unless the switch is exactly true", async () => {
    vi.stubEnv("SINGLE_TAKE_ENABLED", "1");
    expect((await start()).status).toBe(404);
    expect(await (await GET({} as never)).json()).toEqual({ enabled: false, takes: [] });
  });
  it("hides other people's takes", async () => {
    await start();
    rows[0].user_id = "someone-else";
    expect((await poll()).status).toBe(404);
    expect((await (await GET({} as never)).json()).takes).toEqual([]);
  });
});

describe("price", () => {
  it("quotes the provider's own price without sending or saving", async () => {
    const { status, body } = await post({ action: "quote", ...form });
    expect(status).toBe(200);
    expect(body).toMatchObject({ cents: 75, max_cents: 500, within_cap: true, warnings: [] });
    expect(submits).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });
  it.each([
    ["the price moved", () => { cost = 0.9; }, {}, 409],
    ["no amount was confirmed", () => {}, { confirm_cents: undefined }, 409],
    ["the price is above the cap", () => { vi.stubEnv("SINGLE_TAKE_MAX_CENTS", "50"); }, {}, 400],
    ["the price cannot be read", () => { cost = Number.NaN; }, {}, 502],
    ["there is no id", () => {}, { id: "x" }, 400],
    ["the image is on a private address", () => {}, { image_url: "https://10.0.0.1/a.png" }, 400],
    ["the script is empty", () => {}, { script: "" }, 400],
    ["a voice is on a private address", () => {}, { mode: "references", aspect: "16:9", images: [{ url: "https://cdn.test/f.png", note: "x" }], voices: [{ url: "https://localhost/v.wav", name: "V", seconds: 9 }], voices_agreed: true }, 400],
    ["nobody agreed to the use of a voice", () => {}, { mode: "references", aspect: "16:9", images: [{ url: "https://cdn.test/f.png", note: "x" }], voices: [{ url: "https://cdn.test/v.wav", name: "V", seconds: 9 }] }, 400],
    ["the video to continue is missing", () => {}, { mode: "extend" }, 400],
  ])("sends nothing when %s", async (_name, arrange, patch, status) => {
    arrange();
    expect((await start(patch as Row)).status).toBe(status);
    expect(submits).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });
});

describe("sending", () => {
  it("sends one take with the image as first frame", async () => {
    const { status, body } = await start();
    expect(status).toBe(202);
    expect(body.take).toMatchObject({ status: "processing", cents: 75, seconds: 15, video_url: null });
    expect(submits).toEqual([{ model: "happywan-image-to-video", prompt: expect.stringContaining("One single continuous 15-second take"), image_url: form.image_url, duration: 15, resolution: "480p", aspect_ratio: "adaptive", audio: true }]);
    expect(rows[0]).toMatchObject({ request_id: "req-1", status_url: `${API}/predictions/req-1/result` });
  });
  it("sends references and voices, at the price of that very request", async () => {
    const refs = {
      mode: "references", aspect: "9:16", images: [{ url: "https://cdn.test/f.png", note: "his face" }], videos: [{ url: "https://cdn.test/m.mp4", note: "the movement" }],
      voices: [{ url: "https://cdn.test/v.wav", name: "Vincent", seconds: 9 }], voices_agreed: true,
    };
    expect((await start(refs)).status).toBe(202);
    expect(submits[0]).toMatchObject({
      model: "happywan-reference-to-video", images_list: ["https://cdn.test/f.png"], videos_list: ["https://cdn.test/m.mp4"], audios_list: ["https://cdn.test/v.wav"],
      aspect_ratio: "9:16", duration: 15, resolution: "480p", audio: true,
    });
    expect(submits[0]).not.toHaveProperty("image_url");
    expect(quoted).toEqual(submits);
  });
  it("continues an existing video", async () => {
    expect((await start({ mode: "extend", video_url: "https://r2.test/a.mp4" })).status).toBe(202);
    expect(submits[0]).toEqual({ model: "happywan-extend", prompt: expect.stringContaining("The next 15 seconds"), video_url: "https://r2.test/a.mp4", duration: 15, resolution: "480p", audio: true });
    expect(quoted).toEqual(submits);
  });
  it("pays once for a double click", async () => {
    const both = await Promise.all([start(), start()]);
    expect(both.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(submits).toHaveLength(1);
  });
  it("never pays again for an id already used, nor for a second take at the same time", async () => {
    await start();
    expect((await start({ id: ID2 })).status).toBe(409);
    rows[0].status = "failed";
    expect((await start()).status).toBe(409);
    expect(submits).toHaveLength(1);
  });
  it("marks a refusal as not made and lets the administrator try again", async () => {
    submitReply = () => json({ detail: "balance" }, 402);
    expect((await start()).body.take).toMatchObject({ status: "failed", error: expect.stringContaining("402") });
    submitReply = () => json({ request_id: "req-1" });
    expect((await start({ id: ID2 })).status).toBe(202);
  });
  it("refuses a test key", async () => {
    isTest = true;
    expect((await start()).body.take.status).toBe("failed");
    expect(submits).toHaveLength(0);
  });
  it.each([
    ["a server error", () => json({}, 500)],
    ["an unreadable answer", () => new Response("ok")],
    ["no answer", () => Promise.reject(new Error("timeout"))],
  ])("treats %s as possibly billed and blocks a new payment until it is closed", async (_n, reply) => {
    submitReply = reply;
    expect((await start()).body.take.status).toBe("uncertain");
    submitReply = () => json({ request_id: "req-1" });
    expect((await start({ id: ID2 })).status).toBe(409);
    expect(submits).toHaveLength(1);
    expect((await post({ action: "close", id: ID })).body.take.status).toBe("failed");
    expect((await start({ id: ID2 })).status).toBe(202);
  });
  it("turns a send that could not be saved into a doubtful take", async () => {
    updateError = { message: "db down" };
    expect((await start()).status).toBe(500);
    expect(rows[0].status).toBe("submitting");
    updateError = null;
    expect((await poll()).body.take.status).toBe("submitting");
    old("updated_at", 3);
    expect((await poll()).body.take.status).toBe("uncertain");
    expect(submits).toHaveLength(1);
  });
});

describe("following", () => {
  beforeEach(async () => { await start(); });
  it("keeps its own copy of the finished video", async () => {
    expect((await poll()).body.take).toMatchObject({ status: "ready", video_url: `https://r2.test/single-take/${ID}.mp4`, error: null });
  });
  it("keeps what the provider really debited", async () => {
    result = () => json({ status: "completed", outputs: ["https://cdn.muapi.ai/x.mp4"], cost: { amount_usd: 0.8 } });
    expect((await poll()).body.take).toMatchObject({ cents: 75, billed_cents: 80 });
  });
  it("waits while it is being made or when the provider hiccups", async () => {
    result = () => json({ status: "processing" });
    expect((await poll()).body.take.status).toBe("processing");
    result = () => json({}, 503);
    expect((await poll()).body.take.status).toBe("processing");
  });
  it("tries the copy again when storage fails", async () => {
    vi.mocked(downloadAndUploadToR2).mockRejectedValueOnce(new Error("r2"));
    expect((await poll()).body.take.status).toBe("processing");
    expect((await poll()).body.take.status).toBe("ready");
  });
  it.each([
    ["a failure", { status: "failed", error: "nsfw" }],
    ["an image instead of a video", { status: "completed", outputs: ["https://cdn.muapi.ai/x.avif"] }],
  ])("reports %s", async (_n, answer) => {
    result = () => json(answer);
    expect((await poll()).body.take).toMatchObject({ status: "failed", video_url: null });
  });
  it("stops waiting after an hour, and can still fetch the video later", async () => {
    result = () => json({ status: "processing" });
    old("created_at", 61);
    expect((await poll()).body.take).toMatchObject({ status: "uncertain", can_check: true });
    result = () => json({ status: "completed", outputs: ["https://cdn.muapi.ai/x.mp4"] });
    expect((await poll()).body.take.status).toBe("ready");
  });
  it("only closes a doubtful take", async () => expect((await post({ action: "close", id: ID })).status).toBe(409));
});
