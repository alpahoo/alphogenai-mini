import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { requireAdmin } from "../middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadAndUploadToR2 } from "@/lib/r2";
import { triggerAssemblePodcastMultishot } from "@/lib/modal-client";
import { GET, POST } from "./route";
import { resetMuapiKeyCache } from "@/lib/happywan-muapi";

vi.mock("../middleware", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/r2", () => ({ downloadAndUploadToR2: vi.fn(async (_u: string, key: string) => `https://r2.test/${key}`) }));
vi.mock("@/lib/modal-client", () => ({ triggerAssemblePodcastMultishot: vi.fn() }));

type Row = Record<string, unknown>;
const ADMIN = { id: "admin-1", email: "a@test" };
let db: Record<string, Row[]>;
let seq: number;

/** Small in-memory stand-in for Supabase: real filters, so the locks are really exercised. */
function fakeService() {
  return { from(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let op: "select" | "insert" | "update" = "select";
    let payload: Row | Row[] = {};
    let sort: string | null = null;
    const exec = (): { data: Row[] | null; error: unknown } => {
      const rows = (db[table] ??= []);
      if (op === "insert") {
        const list = Array.isArray(payload) ? payload : [payload];
        if (table === "podcast_multishot_runs" && rows.some((r) => r.podcast_id === list[0].podcast_id && ["active", "assembling", "failed"].includes(r.status as string))) {
          return { data: null, error: { code: "23505" } };
        }
        const defaults = table === "podcast_multishot_runs"
          ? { status: "active", reserved_cents: 0, final_url: null, error_message: null }
          : { status: "planned", attempt: 0, video_url: null, error_message: null };
        const added = list.map((r) => ({ id: `row-${++seq}`, ...defaults, updated_at: new Date().toISOString(), ...r }));
        rows.push(...added);
        return { data: added.map((r) => ({ ...r })), error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") hit.forEach((r) => Object.assign(r, { updated_at: new Date().toISOString() }, payload));
      const out = hit.map((r) => ({ ...r }));
      const key = sort;
      if (key) out.sort((a, b) => Number(a[key]) - Number(b[key]));
      return { data: out, error: null };
    };
    const one = () => { const { data, error } = exec(); return Promise.resolve({ data: data?.[0] ?? null, error }); };
    const b: Record<string, unknown> = {
      select: () => b, limit: () => b,
      insert: (p: Row) => { op = "insert"; payload = p; return b; },
      update: (p: Row) => { op = "update"; payload = p; return b; },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b; },
      in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return b; },
      neq: (k: string, v: unknown) => { filters.push((r) => r[k] !== v); return b; },
      order: (k: string) => { sort = k; return b; },
      single: one, maybeSingle: one,
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve().then(exec).then(ok, ko),
    };
    return b;
  } };
}

/** 200 frames = 5.22 s of MP3 per line. */
const audio = new Uint8Array(200 * 417);
for (let i = 0; i < 200; i++) audio.set([0xff, 0xfb, 0x90, 0], i * 417);

let submits: Row[];
let submitReply: () => Response | Promise<Response>;
let pollReply: (id: string) => Response;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const accepted = () => {
  const url = `https://queue.fal.run/alibaba/happy-wan/requests/r${submits.length}`;
  return json({ request_id: `r${submits.length}`, status_url: `${url}/status`, response_url: url });
};
/** The fake HappyWan. */
const fakeFetch = vi.fn(async (input: string, init?: RequestInit) => {
  if (input.startsWith("https://cdn.test/")) return new Response(audio);
  if (init?.method === "POST" && input === "https://queue.fal.run/alibaba/happy-wan/reference-to-video") {
    submits.push(JSON.parse(String(init.body)));
    return submitReply();
  }
  if (input.startsWith("https://queue.fal.run/alibaba/happy-wan/requests/")) return pollReply(input);
  throw new Error(`Unexpected call: ${input}`);
});
const finished = (url: string) => url.endsWith("/status") ? json({ status: "COMPLETED" }) : json({ video: { url: "https://v3.fal.media/x.mp4" } });

const post = async (body: Row) => {
  const res = await POST({ json: async () => body, url: "http://localhost/x" } as never);
  return { status: res.status, body: await res.json() };
};
const form = { podcast_id: "p1", wide_url: "https://i.test/w.png", host_url: "https://i.test/h.png", guest_url: "https://i.test/g.png", block_seconds: 30, provider: "fal" };
const seed = (lines: number) => {
  db.podcasts = [{ id: "p1", user_id: ADMIN.id, language: "fr", aspect_ratio: "16:9", status: "draft" }];
  db.podcast_speakers = [{ id: "s-h", podcast_id: "p1", role: "host", name: "Paul" }, { id: "s-g", podcast_id: "p1", role: "guest", name: "Julie" }];
  db.podcast_segments = Array.from({ length: lines }, (_, i) => ({
    id: `seg${i}`, podcast_id: "p1", speaker_id: i % 2 ? "s-g" : "s-h", text: `Réplique ${i}`, audio_url: `https://cdn.test/${i}.mp3`, status: "ready", order_index: i,
  }));
};
const blocks = () => db.podcast_multishot_blocks ?? [];
const run = () => db.podcast_multishot_runs[0];
const startRun = async () => {
  const quote = await post({ action: "quote", ...form });
  const started = await post({ action: "start", ...form, confirm_cents: quote.body.total_cents });
  return { quote: quote.body, started, runId: started.body.run?.id as string };
};

beforeEach(() => {
  db = {}; seq = 0; submits = []; form.provider = "fal";
  submitReply = accepted; pollReply = finished;
  seed(10); // 10 x 5.57 s: two blocks of 28 s
  vi.stubEnv("PODCAST_HAPPYWAN_ENABLED", "true");
  vi.stubEnv("HAPPYWAN_PROVIDER", "fal");
  vi.stubEnv("FAL_KEY", "test-key");
  vi.stubEnv("HAPPYWAN_MAX_CENTS_PER_RUN", "");
  vi.stubGlobal("fetch", fakeFetch);
  vi.mocked(requireAdmin).mockResolvedValue({ user: ADMIN } as never);
  vi.mocked(createServiceClient).mockImplementation(() => fakeService() as never);
  vi.mocked(triggerAssemblePodcastMultishot).mockReset().mockResolvedValue(undefined);
  vi.mocked(downloadAndUploadToR2).mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("who may use it", () => {
  it("is refused to anyone who is not an admin", async () => {
    vi.mocked(requireAdmin).mockResolvedValue({ response: NextResponse.json({}, { status: 403 }) } as never);
    expect((await post({ action: "start", ...form })).status).toBe(403);
    expect((await GET({ url: "http://localhost/x" } as never)).status).toBe(403);
    expect(submits).toHaveLength(0);
  });
  it("is off unless the switch is exactly true", async () => {
    vi.stubEnv("PODCAST_HAPPYWAN_ENABLED", "1");
    expect((await post({ action: "start", ...form })).status).toBe(404);
  });
  it("hides other people's podcasts and runs", async () => {
    db.podcasts[0].user_id = "someone-else";
    expect((await post({ action: "quote", ...form })).status).toBe(404);
    db.podcasts[0].user_id = ADMIN.id;
    const { runId } = await startRun();
    const sound = (what: string) => GET({ url: `http://localhost/x?run_id=${runId}&sound=${what}` } as never);
    expect([(await sound("0")).status, (await sound("final")).status]).toEqual([404, 404]); // no video yet
    Object.assign(blocks()[0], { video_url: "https://r2.test/b.mp4" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("video")));
    expect(await (await sound("0")).text()).toBe("video");
    run().user_id = "someone-else";
    expect((await sound("0")).status).toBe(404);
    expect((await post({ action: "poll", run_id: runId })).status).toBe(404);
  });
});

describe("price", () => {
  it("quotes without spending or saving anything", async () => {
    const { status, body } = await post({ action: "quote", ...form });
    expect(status).toBe(200);
    expect(body).toMatchObject({ total_seconds: 56, total_cents: 280, within_cap: true });
    expect(body.blocks).toHaveLength(2);
    expect(submits).toHaveLength(0);
    expect(blocks()).toHaveLength(0);
  });
  it.each([undefined, 1, 279, "280"])("does not start when the confirmed price is %s", async (confirm_cents) => {
    expect((await post({ action: "start", ...form, confirm_cents })).status).toBe(409);
    expect(submits).toHaveLength(0);
  });
  it("refuses a podcast above the cap", async () => {
    vi.stubEnv("HAPPYWAN_MAX_CENTS_PER_RUN", "200");
    expect((await post({ action: "start", ...form, confirm_cents: 280 })).status).toBe(400);
    expect(submits).toHaveLength(0);
  });
  it("refuses missing voices and bad image addresses", async () => {
    expect((await post({ action: "quote", ...form, wide_url: "http://i.test/w.png" })).status).toBe(400);
    db.podcast_segments[3].audio_url = null;
    expect((await post({ action: "quote", ...form })).status).toBe(400);
  });
});

describe("spending", () => {
  it("pays for the first block only, then the rest on request, then assembles", async () => {
    const { started, runId } = await startRun();
    expect(started.status).toBe(202);
    expect(submits).toHaveLength(1);
    expect(submits[0]).toMatchObject({ resolution: "480p", duration: 28, reference_image_urls: [form.wide_url, form.host_url, form.guest_url] });
    expect(run().reserved_cents).toBe(140);
    expect(blocks().map((b) => b.status)).toEqual(["processing", "planned"]);

    expect((await post({ action: "continue", run_id: runId, confirm_cents: 140 })).status).toBe(409);
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0].video_url).toBe(`https://r2.test/podcast/multishot/${runId}/0-1.mp4`);
    expect((await post({ action: "continue", run_id: runId, confirm_cents: 1 })).status).toBe(409);
    expect((await post({ action: "continue", run_id: runId, confirm_cents: 140 })).status).toBe(200);
    expect(submits).toHaveLength(2);
    expect(run().reserved_cents).toBe(280);

    expect((await post({ action: "assemble", run_id: runId })).status).toBe(409);
    await post({ action: "poll", run_id: runId });
    expect((await post({ action: "assemble", run_id: runId })).body.run.status).toBe("assembling");
    expect((await post({ action: "assemble", run_id: runId })).status).toBe(409);
    expect(triggerAssemblePodcastMultishot).toHaveBeenCalledTimes(1);
  });
  it("starts once on a double click", async () => {
    const results = await Promise.all([1, 2].map(() => post({ action: "start", ...form, confirm_cents: 280 })));
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    expect(submits).toHaveLength(1);
  });
  it("sends the rest once on a double click", async () => {
    const { runId } = await startRun();
    await post({ action: "poll", run_id: runId });
    await Promise.all([1, 2].map(() => post({ action: "continue", run_id: runId, confirm_cents: 140 })));
    expect(submits).toHaveLength(2);
    expect(run().reserved_cents).toBe(280);
  });
  it("redoes a block once on a double click", async () => {
    const { runId } = await startRun();
    await post({ action: "poll", run_id: runId });
    await Promise.all([1, 2].map(() => post({ action: "redo", run_id: runId, block_index: 0, confirm_cents: 140 })));
    expect(submits).toHaveLength(2);
  });
  it("gives the money back when the provider refuses, and allows a retry", async () => {
    submitReply = () => json({ detail: "no balance" }, 402);
    const { runId } = await startRun();
    expect(blocks()[0].status).toBe("failed");
    expect(run().reserved_cents).toBe(0);
    submitReply = accepted;
    expect((await post({ action: "redo", run_id: runId, block_index: 0, confirm_cents: 140 })).status).toBe(200);
    expect(blocks()[0]).toMatchObject({ status: "processing", attempt: 2 });
  });
  it("keeps the money counted when the answer is unclear, and never resends by itself", async () => {
    submitReply = () => { throw new Error("timeout"); };
    const { runId } = await startRun();
    expect(blocks()[0].status).toBe("uncertain");
    expect(run().reserved_cents).toBe(140);
    submitReply = accepted;
    await post({ action: "poll", run_id: runId });
    expect((await post({ action: "redo", run_id: runId, block_index: 0, confirm_cents: 140 })).status).toBe(409);
    expect(submits).toHaveLength(1);
    expect((await post({ action: "redo", run_id: runId, block_index: 0, confirm_cents: 140, checked_with_provider: true })).status).toBe(200);
    expect(submits).toHaveLength(2);
  });
  it("never goes past the cap, however many redos", async () => {
    const { runId } = await startRun();
    for (let i = 0; i < 4; i++) {
      await post({ action: "poll", run_id: runId });
      await post({ action: "redo", run_id: runId, block_index: 0, confirm_cents: 140 });
    }
    expect(submits).toHaveLength(2);
    expect(run().reserved_cents).toBe(280);
    expect(blocks()[0]).toMatchObject({ status: "ready", video_url: `https://r2.test/podcast/multishot/${runId}/0-2.mp4` });
  });
  it("keeps the finished video after a refused redo", async () => {
    const { runId } = await startRun();
    await post({ action: "poll", run_id: runId });
    submitReply = () => json({}, 422);
    await post({ action: "redo", run_id: runId, block_index: 0, confirm_cents: 140 });
    expect(blocks()[0].status).toBe("ready");
  });
});

describe("following up", () => {
  it("keeps a paid block alive through provider and storage hiccups", async () => {
    const { runId } = await startRun();
    pollReply = () => json({}, 503);
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0].status).toBe("processing");
    pollReply = finished;
    vi.mocked(downloadAndUploadToR2).mockRejectedValueOnce(new Error("R2 down"));
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0].status).toBe("processing");
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0].status).toBe("ready");
  });
  it("flags a send that was interrupted", async () => {
    const { runId } = await startRun();
    Object.assign(blocks()[0], { status: "submitting", updated_at: new Date(Date.now() - 300_000).toISOString() });
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0].status).toBe("uncertain");
  });
  it("reopens the run when the assembly cannot start", async () => {
    const { runId } = await startRun();
    blocks().forEach((b) => Object.assign(b, { status: "ready", video_url: "https://r2.test/a.mp4" }));
    vi.mocked(triggerAssemblePodcastMultishot).mockRejectedValueOnce(new Error("down"));
    expect((await post({ action: "assemble", run_id: runId })).status).toBe(502);
    expect(run().status).toBe("active");
  });
  it("does not close a run while a block is being made", async () => {
    const { runId } = await startRun();
    expect((await post({ action: "cancel", run_id: runId })).status).toBe(409);
    await post({ action: "poll", run_id: runId });
    expect((await post({ action: "cancel", run_id: runId })).body.run.status).toBe("cancelled");
    expect((await post({ action: "continue", run_id: runId, confirm_cents: 140 })).status).toBe(409);
  });
});

describe("with Kie.ai as the provider", () => {
  let kieState: string;
  let kieSubmitCode: number;
  const kieFetch = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.startsWith("https://cdn.test/")) return new Response(audio);
    if (init?.method === "POST" && input === "https://api.kie.ai/api/v1/jobs/createTask") {
      submits.push(JSON.parse(String(init.body)));
      return kieSubmitCode === 200
        ? json({ code: 200, msg: "success", data: { taskId: `k${submits.length}` } })
        : json({ code: kieSubmitCode, msg: "Insufficient credits" }); // Kie: errors come with HTTP 200
    }
    if (input.startsWith("https://api.kie.ai/api/v1/jobs/recordInfo?taskId=")) {
      return json({ code: 200, msg: "success", data: { state: kieState, resultJson: JSON.stringify({ resultUrls: ["https://files.kie.test/v.mp4"] }) } });
    }
    throw new Error(`Unexpected call: ${input}`);
  });
  beforeEach(() => {
    kieState = "generating"; kieSubmitCode = 200;
    vi.stubEnv("HAPPYWAN_PROVIDER", "kie"); form.provider = "kie";
    vi.stubEnv("KIE_API_KEY", "kie-key");
    vi.stubEnv("FAL_KEY", "");
    vi.stubGlobal("fetch", kieFetch);
  });

  it("runs the same paid steps through Kie.ai, at 480P", async () => {
    const { runId } = await startRun();
    expect(submits).toHaveLength(1);
    expect(submits[0]).toMatchObject({ model: "happywan/video", input: { resolution: "480P", duration: 28 } });
    expect((submits[0].input as { prompt: string }).prompt).toContain("Image1");
    expect(blocks()[0]).toMatchObject({ status: "processing", request_id: "k1" });
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0].status).toBe("processing");
    kieState = "success";
    await post({ action: "poll", run_id: runId });
    expect(downloadAndUploadToR2).toHaveBeenCalledWith("https://files.kie.test/v.mp4", `podcast/multishot/${runId}/0-1.mp4`);
    expect((await post({ action: "continue", run_id: runId, confirm_cents: 140 })).status).toBe(200);
    expect(submits).toHaveLength(2);
  });
  it("gives the money back when Kie.ai says the credits are too low", async () => {
    kieSubmitCode = 402;
    await startRun();
    expect(blocks()[0].status).toBe("failed");
    expect(run().reserved_cents).toBe(0);
  });
  it("tells the page which provider is used", async () => {
    const res = await GET({ url: "http://localhost/x" } as never);
    expect((await res.json()).providers).toEqual(["metaso", "kie"]);
  });
});

describe("with MuAPI, the other provider", () => {
  let muStatus: string;
  let muOutput: string;
  let muTestKey: boolean;
  const muFetch = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.startsWith("https://cdn.test/")) return new Response(audio);
    if (input === "https://api.muapi.ai/api/v1/key/info") return json({ is_test: muTestKey });
    if (init?.method === "POST" && input === "https://api.muapi.ai/api/v1/happywan-reference-to-video") {
      submits.push(JSON.parse(String(init.body)));
      return json({ request_id: `m${submits.length}`, status: "processing" });
    }
    if (/^https:\/\/api\.muapi\.ai\/api\/v1\/predictions\/m\d+\/result$/.test(input)) {
      return json(muStatus === "completed" ? { status: "completed", outputs: [muOutput] } : { status: muStatus });
    }
    throw new Error(`Unexpected call: ${input}`);
  });
  beforeEach(() => {
    muStatus = "processing"; muOutput = "https://cdn.muapi.ai/v.mp4"; muTestKey = false;
    resetMuapiKeyCache();
    vi.stubEnv("HAPPYWAN_PROVIDER", ""); form.provider = "muapi";
    vi.stubEnv("MUAPI_API_KEY", "mu-key");
    vi.stubEnv("FAL_KEY", "");
    vi.stubGlobal("fetch", muFetch);
  });

  it("runs the paid steps through MuAPI at 480p when no provider is set", async () => {
    const { runId } = await startRun();
    expect(submits[0]).toMatchObject({ resolution: "480p", duration: 28 });
    expect(blocks()[0]).toMatchObject({ status: "processing", request_id: "m1" });
    muStatus = "completed";
    await post({ action: "poll", run_id: runId });
    expect(downloadAndUploadToR2).toHaveBeenCalledWith("https://cdn.muapi.ai/v.mp4", `podcast/multishot/${runId}/0-1.mp4`);
    expect((await (await GET({ url: "http://localhost/x" } as never)).json())).toMatchObject({ providers: ["metaso", "muapi"], provider_warnings: { muapi: null } });
  });
  it("warns on the page and sends nothing with a MuAPI test key", async () => {
    muTestKey = true;
    expect((await (await GET({ url: "http://localhost/x" } as never)).json()).provider_warnings.muapi).toContain("clé de TEST");
    await startRun();
    expect(submits).toHaveLength(0);
    expect(blocks()[0].status).toBe("failed");
    expect(run().reserved_cents).toBe(0);
  });
  it("marks a block failed when the provider sends back an image", async () => {
    const { runId } = await startRun();
    muStatus = "completed"; muOutput = "https://cdn.muapi.ai/assets/fac35a2c.avif";
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0]).toMatchObject({ status: "failed", video_url: null });
    expect(downloadAndUploadToR2).not.toHaveBeenCalled();
  });
});

describe("with Metaso, the default provider", () => {
  let perSecond: number;
  let credits: number;
  let keys: string[];
  let refuse: boolean;
  const meta = "https://metaso.cn/api/minimax/v2";
  const metaFetch = vi.fn(async (input: string, init?: RequestInit) => {
    if (input.startsWith("https://cdn.test/")) return new Response(audio);
    if (input === `${meta}/credits/estimate`) {
      return perSecond ? json({ errCode: 0, data: { totalCreditCost: JSON.parse(String(init!.body)).outputVideoSeconds * perSecond } }) : json({}, 500);
    }
    if (input === `${meta}/credits/balance`) return json({ balance: 500 });
    if (input === `${meta}/video_generation`) {
      if (refuse) return json({ message: "no credits" }, 402);
      keys.push((init!.headers as Record<string, string>)["Idempotency-Key"]);
      submits.push(JSON.parse(String(init!.body)));
      return json({ task_id: `t${submits.length}` });
    }
    if (input.endsWith("/usage")) return json({ total_credits: credits });
    if (input.startsWith(`${meta}/query/video_generation/t`)) return json({ task: { status: "succeeded", content: { url: "https://files.metaso.test/v.mp4" } } });
    throw new Error(`Unexpected call: ${input}`);
  });
  beforeEach(() => {
    perSecond = 26.23; credits = 28 * 30.6; keys = []; refuse = false;
    vi.stubEnv("HAPPYWAN_PROVIDER", "");
    vi.stubEnv("METASO_API_KEY", "meta-key");
    form.provider = undefined as never; // nothing said: Metaso
    vi.stubGlobal("fetch", metaFetch);
  });

  it("quotes what Metaso really bills, above its own estimate, and says when credits are short", async () => {
    const { body } = await post({ action: "quote", ...form });
    expect(body).toMatchObject({ provider: "metaso", total_seconds: 56, total_cents: 176, credits: 1714 });
    expect(body.warnings[0]).toContain("Il ne reste que 500 crédits");
    expect(submits).toHaveLength(0);
  });
  it("sends the same block with both reference names and a key of its own, then reads the result", async () => {
    const { runId, started } = await startRun();
    expect(started.body.run.provider).toBe("metaso");
    expect(submits[0]).toMatchObject({ model: "happywan", resolution: "480p", duration: 28, ratio: "16:9" });
    const content = submits[0].content as { type: string; text?: string; role?: string }[];
    expect(content.map((c) => c.role ?? c.type)).toEqual(["text", "reference_image", "reference_image", "reference_image", "reference_audio", "reference_audio"]);
    for (const name of ["Image1 (图1) is the wide shot", "Image3 (图3)", "Audio2 (音频2)"]) expect(content[0].text).toContain(name);
    expect(content[0].text!.match(/图1/g)).toHaveLength(1);
    expect(run()).toMatchObject({ reserved_cents: 88, cents_per_second: 4 });
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0]).toMatchObject({ status: "ready", error_message: null });
    await post({ action: "redo", run_id: runId, block_index: 0, confirm_cents: 88 });
    expect(keys).toEqual([`${blocks()[0].id}-1`, `${blocks()[0].id}-2`]);
  });
  it("says when the bill is above the confirmed price", async () => {
    credits = 1000;
    const { runId } = await startRun();
    await post({ action: "poll", run_id: runId });
    expect(blocks()[0].status).toBe("ready");
    expect(blocks()[0].error_message).toContain("facturé 1,03");
  });
  it("sends nothing more once Metaso costs more, or when its price cannot be read", async () => {
    const { runId } = await startRun();
    await post({ action: "poll", run_id: runId });
    perSecond = 30;
    expect((await post({ action: "continue", run_id: runId, confirm_cents: 88 })).status).toBe(409);
    expect((await post({ action: "redo", run_id: runId, block_index: 0, confirm_cents: 88 })).status).toBe(409);
    perSecond = 0;
    expect((await post({ action: "continue", run_id: runId, confirm_cents: 88 })).status).toBe(502);
    expect((await post({ action: "quote", ...form })).status).toBe(502);
    expect(submits).toHaveLength(1);
    expect(run().reserved_cents).toBe(88);
  });
  it("gives the money back when Metaso refuses", async () => {
    refuse = true;
    await startRun();
    expect(blocks()[0].status).toBe("failed");
    expect(run().reserved_cents).toBe(0);
  });
  it("keeps an older run with the provider set on the server", async () => {
    const { runId } = await startRun();
    await post({ action: "poll", run_id: runId });
    const inputs = run().inputs as Row;
    delete inputs.provider; delete inputs.cents_per_second;
    run().cents_per_second = 5;
    const { body } = await post({ action: "poll", run_id: runId });
    expect(body.run.provider).toBe("muapi");
    expect(body.blocks[0].cents).toBe(140);
  });
  it("refuses an unknown provider, and says when the key is missing", async () => {
    expect((await post({ action: "quote", ...form, provider: "kie" })).status).toBe(400);
    vi.stubEnv("METASO_API_KEY", "");
    expect((await (await GET({ url: "http://localhost/x" } as never)).json()).provider_warnings.metaso).toContain("METASO_API_KEY manque");
  });
});

describe("changing the text before paying", () => {
  const looks = { host_look: "man, navy turtleneck", guest_look: "woman, curly hair" };

  it("warns when the hosts have no look or a generic name, without blocking", async () => {
    const plain = await post({ action: "quote", ...form });
    expect(plain.status).toBe(200);
    expect(plain.body.warnings).toEqual([expect.stringContaining("Décrivez les deux personnes")]);
    db.podcast_speakers[0].name = "Host";
    const generic = await post({ action: "quote", ...form, ...looks });
    expect(generic.body.warnings).toEqual([expect.stringContaining("vrais prénoms")]);
    const named = await post({ action: "quote", ...form, ...looks, host_name: "Paul" });
    expect(named.body).toMatchObject({ warnings: [], host_name: "Paul" });
    expect(named.body.blocks[0].prompt).toContain("Paul is the person on the left (man, navy turtleneck)");
  });

  it("re-prices a line rewritten before the start, and keeps the recorded voice samples", async () => {
    const before = await post({ action: "quote", ...form });
    const longer = "Réplique zéro, un peu plus longue";
    const after = await post({ action: "quote", ...form, line_texts: { seg0: longer } });
    expect(after.body.blocks[0].lines[0]).toMatchObject({ id: "seg0", text: longer });
    expect(after.body.total_cents).toBeGreaterThan(before.body.total_cents);
    expect((await post({ action: "quote", ...form, line_texts: { seg0: "  " } })).status).toBe(400);

    await post({ action: "start", ...form, line_texts: { seg0: longer }, confirm_cents: after.body.total_cents });
    expect((submits[0].prompt as string)).toContain(longer);
    expect(run().inputs).toMatchObject({ audioUrls: ["https://cdn.test/0.mp3", "https://cdn.test/1.mp3"] });
  });

  it("rewrites a planned block for free, then charges its new price", async () => {
    const { runId } = await startRun();
    await post({ action: "poll", run_id: runId });
    const snap = (await post({ action: "poll", run_id: runId })).body;
    const second = snap.blocks[1];
    expect(second).toMatchObject({ status: "planned", editable: true });
    const texts = second.lines.map(() => "Oui.");
    texts[0] = "Ah bon, vraiment";

    const edited = await post({ action: "edit_block", run_id: runId, block_index: 1, texts });
    expect(edited.status).toBe(200);
    expect(submits).toHaveLength(1); // nothing sent
    const block = edited.body.blocks[1];
    expect(block.lines[0].text).toBe(texts[0]);
    expect(block.seconds).toBeLessThan(second.seconds);
    expect(blocks()[1].prompt).toContain(texts[0]);

    expect((await post({ action: "continue", run_id: runId, confirm_cents: second.cents })).status).toBe(409);
    expect((await post({ action: "continue", run_id: runId, confirm_cents: block.cents })).status).toBe(200);
    expect(submits[1].prompt).toContain(texts[0]);
    expect(submits[1].duration).toBe(block.seconds);
  });

  it("refuses to rewrite a block being generated, a bad line count, or an old run", async () => {
    const { runId, started } = await startRun();
    const lines = started.body.blocks[0].lines;
    expect(blocks()[0].status).toBe("processing");
    expect((await post({ action: "edit_block", run_id: runId, block_index: 0, texts: lines.map(() => "x") })).status).toBe(409);
    expect((await post({ action: "edit_block", run_id: runId, block_index: 1, texts: ["seule"] })).status).toBe(400);
    delete (run().inputs as Row).plan;
    expect((await post({ action: "edit_block", run_id: runId, block_index: 1, texts: ["x"] })).status).toBe(409);
  });

  it("redoes a block edited after its video before moving on, and flags it until then", async () => {
    const small = { ...form, block_seconds: 15 };
    const q = (await post({ action: "quote", ...small })).body;
    const id = (await post({ action: "start", ...small, confirm_cents: q.total_cents })).body.run.id;
    const ready = (await post({ action: "poll", run_id: id })).body.blocks[0];
    expect(ready).toMatchObject({ status: "ready", editable: true, text_changed: false });
    const texts = ready.lines.map(() => "Oui.");

    const edited = (await post({ action: "edit_block", run_id: id, block_index: 0, texts })).body.blocks[0];
    expect(edited).toMatchObject({ status: "ready", text_changed: true });
    expect(edited.video_url).toBeTruthy(); // the paid video stays until the redo
    expect(submits).toHaveLength(1);

    // "Next block only" redoes block 1 with the new text, not block 2.
    expect((await post({ action: "continue", run_id: id, only_next: true, confirm_cents: q.blocks[1].cents })).status).toBe(409);
    const res = await post({ action: "continue", run_id: id, only_next: true, confirm_cents: edited.cents });
    expect(res.status).toBe(200);
    expect(submits).toHaveLength(2);
    expect(submits[1].prompt).toContain('"Oui."');
    expect(res.body.blocks[0]).toMatchObject({ status: "processing", text_changed: false });
    expect(res.body.blocks[1].status).toBe("planned");
  });

  it("can pay for the next block only", async () => {
    const small = { ...form, block_seconds: 15 };
    const q = (await post({ action: "quote", ...small })).body;
    expect(q.blocks.length).toBeGreaterThan(2);
    const started = await post({ action: "start", ...small, confirm_cents: q.total_cents });
    const id = started.body.run.id;
    await post({ action: "poll", run_id: id });
    const res = await post({ action: "continue", run_id: id, only_next: true, confirm_cents: q.blocks[1].cents });
    expect(res.status).toBe(200);
    expect(submits).toHaveLength(2);
    expect(res.body.blocks.filter((b: { status: string }) => b.status === "planned")).toHaveLength(q.blocks.length - 2);
  });
});
