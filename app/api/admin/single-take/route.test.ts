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
let balance: number;
let credits: { price: number; left: number; billed: number | null };
let metasoReplies: (() => Response | Promise<Response>)[];
let metasoTask: () => Response;
let isTest: boolean;
let submitReply: () => Response | Promise<Response>;
let result: () => Response;
let director: () => Response;
let asked: Row[];
const METASO = "https://metaso.cn/api/minimax/v2";
const fakeFetch = vi.fn(async (url: string, init?: RequestInit) => {
  if (url === `${METASO}/credits/estimate`) { quoted.push(JSON.parse(String(init?.body))); return json({ errCode: 0, data: { totalCreditCost: credits.price } }); }
  if (url === `${METASO}/credits/balance`) return json({ balance: credits.left });
  if (url === `${METASO}/video_generation`) {
    submits.push({ key: (init?.headers as Record<string, string>)["Idempotency-Key"], ...JSON.parse(String(init?.body)) });
    return (metasoReplies.shift() ?? (() => json({ task_id: "424" })))();
  }
  if (url === `${METASO}/query/video_generation/424`) return metasoTask();
  if (url === `${METASO}/query/video_generation/424/usage`) return credits.billed === null ? json({}, 500) : json({ total_credits: credits.billed });
  if (url === `${API}/account/balance`) return json({ balance, bonus_balances: {} });
  if (url === `${API}/key/info`) return json({ is_test: isTest });
  const model = MODELS.find((m) => url === `${API}/${m}` || url === `${API}/models/${m}/estimate-cost`);
  if (model && url.endsWith("/estimate-cost")) { quoted.push({ model, ...JSON.parse(String(init?.body)) }); return json({ cost }); }
  if (model) { submits.push({ model, ...JSON.parse(String(init?.body)) }); return submitReply(); }
  if (url === `${API}/predictions/req-1/result`) return result();
  if (url === "https://gw.test/v1/chat/completions") { asked.push(JSON.parse(String(init?.body))); return director(); }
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
  rows = []; submits = []; quoted = []; cost = 0.75; balance = 50; isTest = false; updateError = null;
  submitReply = () => json({ request_id: "req-1", status: "processing" });
  result = () => json({ status: "completed", outputs: ["https://cdn.muapi.ai/x.mp4"] });
  asked = [];
  director = () => json({ model: "m", usage: { total_tokens: 4321 }, choices: [{ message: { content: JSON.stringify({ questions: [], script: '0-15s: VINCENT says: "Bonsoir."', changes: [{ what: "a", why: "b" }] }) } }] });
  credits = { price: 393.45, left: 5000, billed: 393.45 }; metasoReplies = [];
  metasoTask = () => json({ task: { id: "424", status: "succeeded", content: { url: "https://cdn.metaso.cn/x.mp4?sign=1" } } });
  resetMuapiKeyCache();
  fakeFetch.mockClear();
  vi.stubEnv("SINGLE_TAKE_ENABLED", "true");
  vi.stubEnv("SINGLE_TAKE_MAX_CENTS", "");
  vi.stubEnv("MUAPI_API_KEY", "key");
  vi.stubEnv("METASO_API_KEY", "ms-key");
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
    expect((await GET({ url: "http://localhost/x" } as never)).status).toBe(403);
    expect(submits).toHaveLength(0);
  });
  it("is off unless the switch is exactly true", async () => {
    vi.stubEnv("SINGLE_TAKE_ENABLED", "1");
    expect((await start()).status).toBe(404);
    expect(await (await GET({ url: "http://localhost/x" } as never)).json()).toEqual({ enabled: false, takes: [] });
  });
  it("hides other people's takes", async () => {
    await start();
    rows[0].user_id = "someone-else";
    expect((await poll()).status).toBe(404);
    expect((await (await GET({ url: "http://localhost/x" } as never)).json()).takes).toEqual([]);
  });
});

describe("the sound of a take", () => {
  const sound = (id: string) => GET({ url: `http://localhost/x?sound=${id}` } as never);
  it("passes the stored video of the caller, and of nobody else", async () => {
    await start();
    expect((await sound(ID)).status).toBe(404); // no video yet
    Object.assign(rows[0], { status: "ready", video_url: "https://r2.test/a.mp4" });
    const asked = vi.fn(async () => new Response("video"));
    vi.stubGlobal("fetch", asked);
    const res = await sound(ID);
    expect([res.status, await res.text(), res.headers.get("cache-control")]).toEqual([200, "video", "private, max-age=3600"]);
    expect(asked).toHaveBeenCalledWith("https://r2.test/a.mp4", expect.anything());
    rows[0].user_id = "someone-else";
    expect((await sound(ID)).status).toBe(404);
    expect(asked).toHaveBeenCalledTimes(1);
  });
  it("says so when the storage does not answer", async () => {
    await start();
    Object.assign(rows[0], { status: "ready", video_url: "https://r2.test/a.mp4" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    expect((await sound(ID)).status).toBe(502);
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
    ["Metaso is asked to continue a video", () => {}, { provider: "metaso", mode: "extend", video_url: "https://r2.test/a.mp4", video_seconds: 15 }, 400],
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
      mode: "references", aspect: "9:16", images: [{ url: "https://cdn.test/f.png", note: "his face" }], videos: [{ url: "https://cdn.test/m.mp4", note: "the movement", seconds: 4.46 }],
      voices: [{ url: "https://cdn.test/v.wav", name: "Vincent", seconds: 9 }], voices_agreed: true,
    };
    expect((await start(refs)).status).toBe(409); // the 5 s of the video sent are billed too
    quoted = [];
    expect((await start({ ...refs, confirm_cents: 100 })).status).toBe(202);
    expect(submits[0]).toMatchObject({
      model: "happywan-reference-to-video", images_list: ["https://cdn.test/f.png"], videos_list: ["https://cdn.test/m.mp4"], audios_list: ["https://cdn.test/v.wav"],
      aspect_ratio: "9:16", duration: 15, resolution: "480p", audio: true,
    });
    expect(submits[0]).not.toHaveProperty("image_url");
    expect(quoted).toEqual(submits);
  });
  it("continues an existing video", async () => {
    expect((await start({ mode: "extend", video_url: "https://r2.test/a.mp4", video_seconds: 15, confirm_cents: 150 })).status).toBe(202);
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
    old("updated_at", 4);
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

describe("balance", () => {
  it("says when the account cannot pay, at either provider", async () => {
    balance = 0.5; credits.left = 41.85;
    expect((await post({ action: "quote", ...form })).body.warnings[0].replace(/\s/g, " ")).toContain("Il ne reste que 0,50 $US chez MuAPI pour 0,75 $US");
    expect((await post({ action: "quote", ...form, provider: "metaso" })).body.warnings[0]).toContain("Il ne reste que 41.85 crédits chez Metaso pour 393.45");
  });
  it("still gives the price when the balance cannot be read", async () => {
    balance = Number.NaN; credits.left = Number.NaN;
    expect((await post({ action: "quote", ...form })).body).toMatchObject({ cents: 75, warnings: [] });
    vi.stubEnv("METASO_API_KEY", "");
    expect((await post({ action: "quote", ...form, provider: "metaso" })).body).toMatchObject({ credits: 393.45, cents: 41, warnings: [] });
    expect((await (await GET({ url: "http://localhost/x" } as never)).json()).provider_warnings).toMatchObject({ muapi: null, metaso: expect.stringContaining("METASO_API_KEY") });
  });
});

describe("Metaso", () => {
  const go = (patch: Row = {}) => start({ provider: "metaso", confirm_cents: 41, ...patch });
  it("sends the image as first frame, with the take's id against double billing", async () => {
    expect((await go()).body.take).toMatchObject({ status: "processing", cents: 41 });
    expect(submits).toEqual([{
      key: ID, model: "happywan", resolution: "480p", duration: 15, ratio: "adaptive", model_parameters: { generate_audio: true },
      content: [{ type: "text", text: expect.stringContaining("One single continuous") }, { type: "image_url", image_url: { url: form.image_url }, role: "first_frame" }],
    }]);
    expect(rows[0]).toMatchObject({ request_id: "424", status_url: `${METASO}/query/video_generation/424` });
    expect(fakeFetch.mock.calls.some(([url]) => url.startsWith(API) && !url.endsWith("/key/info"))).toBe(false);
  });
  it("sends images, videos and voices, and prices the videos", async () => {
    await go({
      mode: "references", aspect: "9:16", images: [{ url: "https://cdn.test/f.png", note: "his face" }], videos: [{ url: "https://cdn.test/m.mp4", note: "the movement", seconds: 45.06 }],
      voices: [{ url: "https://cdn.test/v.wav", name: "Vincent", seconds: 9 }], voices_agreed: true,
    });
    expect(quoted[0]).toMatchObject({ model: "happywan", outputVideoSeconds: 15, inputVideoSeconds: 45, inputImageCount: 1 });
    expect(submits[0]).toMatchObject({ ratio: "9:16" });
    expect((submits[0].content as Row[]).slice(1)).toEqual([
      { type: "image_url", image_url: { url: "https://cdn.test/f.png" }, role: "reference_image" },
      { type: "video_url", video_url: { url: "https://cdn.test/m.mp4" }, role: "reference_video" },
      { type: "audio_url", audio_url: { url: "https://cdn.test/v.wav" }, role: "reference_audio" },
    ]);
  });
  it("keeps the video and what was really debited, or the video alone", async () => {
    credits.billed = 500;
    await go();
    expect((await poll()).body.take).toMatchObject({ status: "ready", cents: 41, billed_cents: 52, video_url: `https://r2.test/single-take/${ID}.mp4` });
    rows[0].status = "processing"; credits.billed = null;
    expect((await poll()).body.take).toMatchObject({ status: "ready", billed_cents: null });
  });
  it("waits, and reports a failure", async () => {
    await go();
    for (const hiccup of [() => json({ task: { status: "queued" } }), () => json({}, 404), () => json({}, 503), () => json({})]) {
      metasoTask = hiccup;
      expect((await poll()).body.take.status).toBe("processing");
    }
    metasoTask = () => json({ task: { status: "failed", error: { message: "audit" } } });
    expect((await poll()).body.take).toMatchObject({ status: "failed", error: "Metaso failed: audit" });
  });
  it("marks a clear refusal as not made", async () => {
    metasoReplies = [() => json({ error: { message: "insufficient balance (1008)" } }, 402)];
    expect((await go()).body.take).toMatchObject({ status: "failed", error: expect.stringContaining("1008") });
    expect(submits).toHaveLength(1);
  });
  it.each([
    ["no answer", () => Promise.reject(new Error("timeout"))],
    ["a server error", () => json({}, 500)],
  ])("after %s, asks again with the same key", async (_n, reply) => {
    metasoReplies = [reply];
    expect((await go()).body.take.status).toBe("processing");
    expect(submits.map((s) => s.key)).toEqual([ID, ID]);
  });
  it("stays doubtful when the second answer is a refusal: the first may have gone through", async () => {
    metasoReplies = [() => Promise.reject(new Error("timeout")), () => json({}, 429)];
    expect((await go()).body.take.status).toBe("uncertain");
    expect((await go({ id: ID2 })).status).toBe(409);
    expect(submits).toHaveLength(2);
  });
});

describe("director", () => {
  const ask = (patch: Row = {}) => post({ action: "direct", take: { ...form, voices: [{ url: "https://cdn.test/v.wav", name: "VINCENT", seconds: 9 }] }, wishes: "plus calme", answers: [], ...patch });
  beforeEach(() => {
    vi.stubEnv("SINGLE_TAKE_DIRECTOR_ENABLED", "true");
    vi.stubEnv("RESEARCH_LLM_GATEWAY_URL", "https://gw.test/");
    vi.stubEnv("RESEARCH_LLM_SERVICE_TOKEN", "t");
    vi.stubEnv("RESEARCH_LLM_MODEL", "");
    vi.stubEnv("SINGLE_TAKE_DIRECTOR_MODEL", "director-model");
  });
  it("is off unless its own switch is exactly true, and says so to the page", async () => {
    vi.stubEnv("SINGLE_TAKE_DIRECTOR_ENABLED", "1");
    expect((await ask()).status).toBe(404);
    expect((await (await GET({ url: "http://localhost/x" } as never)).json()).director).toBe(false);
    expect(asked).toHaveLength(0);
  });
  it("sends only text to the chosen model, and never starts a take", async () => {
    const { status, body } = await ask();
    expect(status).toBe(200);
    expect(body).toMatchObject({ script: '0-15s: VINCENT says: "Bonsoir."', changes: [{ what: "a", why: "b" }], model: "m", tokens: 4321 });
    expect(asked[0]).toMatchObject({ model: "director-model" });
    expect(JSON.stringify(asked[0])).not.toContain("https://");
    expect(submits).toHaveLength(0);
    expect(rows).toHaveLength(0);
  });
  it.each([
    ["an unreadable answer", () => json({ choices: [{ message: { content: "sorry" } }] }), 502],
    ["a busy gateway", () => json({}, 429), 502],
  ])("explains %s", async (_n, reply, status) => {
    director = reply;
    const res = await ask();
    expect(res.status).toBe(status);
    expect(res.body.error).toMatch(/Redemandez|redemandez/);
  });
  it("asks for a script or a wish first", async () => {
    expect((await ask({ take: { ...form, script: "" }, wishes: " " })).status).toBe(400);
    expect(asked).toHaveLength(0);
  });
});
