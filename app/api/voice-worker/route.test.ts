import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireAdmin } from "../admin/middleware";
import { createServiceClient } from "@/lib/supabase/service";
import { downloadAndUploadToR2 } from "@/lib/r2";
import { GET, POST as PAGE } from "../admin/voice-fixes/route";
import { POST as WORKER } from "./route";

vi.mock("../admin/middleware", () => ({ requireAdmin: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/r2", () => ({ downloadAndUploadToR2: vi.fn(async (_u: string, key: string) => `https://r2.test/${key}`) }));

type Row = Record<string, unknown>;
const OPEN = ["waiting", "working", "save_waiting", "saving"];
let db: Record<string, Row[]>;
let seq = 0;

/** In-memory stand-in for Supabase, with real filters and the « one open job per block » rule. */
function fakeService() {
  const table = (name: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let op = "select", payload: Row = {};
    const clash = (id: unknown, block: unknown, status: unknown) => name === "voice_fixes" && OPEN.includes(String(status)) && db[name].some((r) => r.id !== id && (r.take_id ?? r.block_id) === block && OPEN.includes(String(r.status)));
    const exec = () => {
      const rows = (db[name] ??= []);
      if (op === "insert") {
        const row: Row = { id: `fix-${++seq}`, status: "waiting", takes: [], choice: null, result_url: null, progress: 0, claim_id: null, claims: 0, error_message: null, created_at: new Date(seq).toISOString(), updated_at: new Date().toISOString(), ...payload };
        if (clash(row.id, row.take_id ?? row.block_id, row.status)) return { data: null, error: { code: "23505" } };
        rows.push(row);
        return { data: [row], error: null };
      }
      const hit = rows.filter((r) => filters.every((f) => f(r)));
      if (op === "update") {
        if (payload.status && hit.some((r) => clash(r.id, r.take_id ?? r.block_id, payload.status))) return { data: null, error: { code: "23505" } };
        hit.forEach((r) => Object.assign(r, { updated_at: new Date().toISOString() }, payload));
      }
      return { data: structuredClone(hit), error: null };
    };
    const b: Record<string, unknown> = {
      select: () => b, order: () => b,
      insert: (p: Row) => { op = "insert"; payload = p; return b; }, update: (p: Row) => { op = "update"; payload = p; return b; },
      eq: (k: string, v: unknown) => { filters.push((r) => r[k] === v); return b; }, in: (k: string, v: unknown[]) => { filters.push((r) => v.includes(r[k])); return b; },
      maybeSingle: () => { const { data, error } = exec(); return Promise.resolve({ data: data?.[0] ?? null, error }); },
      then: (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) => Promise.resolve().then(exec).then(ok, ko),
    };
    return b;
  };
  const storage = { from: () => ({
    createSignedUploadUrl: async (p: string) => ({ data: { signedUrl: `https://up.test/${p}` }, error: null }),
    createSignedUrl: async (p: string) => ({ data: { signedUrl: `https://get.test/${p}` }, error: null }),
    download: async () => ({ data: new Blob(["wav"]), error: null }),
  }) };
  return { from: table, storage };
}

const SPANS = [{ from: 0.3, to: 5.2 }, { from: 5.7, to: 12.9 }, { from: 13.3, to: 16.5 }, { from: 17.1, to: 23.6 }];
const page = async (body: Row) => { const r = await PAGE({ json: async () => ({ run_id: "run", block_index: 0, ...body }) } as never); return { status: r.status, body: await r.json() }; };
const pc = async (body: Row, key = "cle-secrete") => { const r = await WORKER({ headers: new Headers({ authorization: `Bearer ${key}` }), json: async () => body } as never); return { status: r.status, body: await r.json() }; };
const ask = (line = 3, more: Row = {}) => page({ action: "create", line, text: "Ils utilisent des algorithmes", spans: SPANS, ...more });
/** The computer makes the three takes. */
async function makeTakes(from = 17.2, to = 23.5) {
  const { job } = (await pc({ action: "claim" })).body;
  await pc({ action: "takes", id: job.id, claim_id: job.claim_id, takes: [0, 1, 2].map((file) => ({ file, from, to, doubts: file ? ["voix plus aigue"] : [] })) });
  return job;
}
const keepBody = (id: string, more: Row = {}) => ({ action: "keep", id, take: 0, shift: 0.05, from: 17.2, to: 23.5, gain_db: 0, ...more });
async function keepIt(id: string, more: Row = {}) {
  expect((await page(keepBody(id, more))).status).toBe(200);
  const { job } = (await pc({ action: "claim" })).body;
  return { job, done: await pc({ action: "saved", id: job.id, claim_id: job.claim_id }) };
}
const block = () => db.podcast_multishot_blocks[0];

beforeEach(() => {
  vi.stubEnv("VOICE_STUDIO_WORKER_SECRET", "cle-secrete");
  vi.mocked(requireAdmin).mockResolvedValue({ user: { id: "admin", email: "a@test" } });
  vi.mocked(createServiceClient).mockReturnValue(fakeService() as never);
  vi.mocked(downloadAndUploadToR2).mockClear();
  db = {
    podcast_multishot_runs: [{ id: "run", user_id: "admin", status: "active", inputs: { plan: [{ index: 0, lines: ["host", "guest", "host", "guest"].map((role, i) => ({ role, text: `Texte ${i}` })) }] } }],
    podcast_multishot_blocks: [{ id: "b0", run_id: "run", block_index: 0, seconds: 29, status: "ready", attempt: 1, video_url: "https://r2.test/v1.mp4" }],
    voice_fixes: [],
  };
});

describe("voice corrections of a single take", () => {
  const TIMES = [{ from: 0.5, to: 2 }, { from: 2.5, to: 4.1 }, { from: 5, to: 6.8 }, { from: 7.5, to: 9.2 }];
  const take = async (body: Row) => { const r = await PAGE({ json: async () => ({ take_id: "t", ...body }) } as never); return { status: r.status, body: await r.json() }; };
  const askTake = (line = 1, more: Row = {}) => take({ action: "create", line, text: "Morel, Théo", spans: TIMES, ...more });
  const script = (who = "THÉO") => `0-5s: VINCENT says: "Nom, prénom." Then ${who} answers: "Morel, Théo."\n\n5-10s: VINCENT asks: "Le badge ?" Then THÉO answers: "C'est le tien."`;
  const inputs = (more: Row = {}) => ({ mode: "references", language: "fr", scene: "", offscreen: "", voices: [{ name: "VINCENT" }, { name: "THÉO" }], script: script(), ...more });
  const row = () => db.single_takes[0];
  beforeEach(() => { db.single_takes = [{ id: "t", user_id: "admin", status: "ready", seconds: 10, video_url: "https://r2.test/t.mp4", inputs: inputs() }]; });

  it("copies the voice from the person's short lines, and files it under the take only", async () => {
    expect((await askTake()).status).toBe(200);
    expect(db.voice_fixes[0]).toMatchObject({ take_id: "t" });
    expect(db.voice_fixes[0]).not.toHaveProperty("run_id");
    expect((await pc({ action: "claim" })).body.job.request).toMatchObject({ language: "fr", ref: { text: "Morel, Théo. C'est le tien.", parts: [{}, {}] } });
  });

  it("replaces the take's video once kept, and puts the original back", async () => {
    await askTake(); const { id } = await makeTakes(2.5, 4.1);
    expect((await take(keepBody(id, { from: 2.5, to: 4.1 }))).status).toBe(200);
    const { job } = (await pc({ action: "claim" })).body;
    await pc({ action: "saved", id, claim_id: job.claim_id });
    expect(row().video_url).toMatch(/single-take\/t-voix-.+\.mp4$/);
    expect((await take({ action: "restore" })).body).toMatchObject({ corrected: false, video_url: "https://r2.test/t.mp4" });
  });

  it("refuses a continued video, another language, an unknown voice and another administrator", async () => {
    row().inputs = inputs({ mode: "extend" });
    expect((await askTake()).body.error).toContain("continue une autre vidéo");
    row().inputs = inputs({ language: "zh" });
    expect((await askTake()).body.error).toContain("langue");
    row().inputs = inputs({ script: '0-5s: "Nom, prénom." "Morel, Théo."\n\n5-10s: "Le badge ?" "Le tien."' });
    expect((await askTake()).body.error).toContain("3 secondes"); // nobody knows who speaks: voices are never mixed
    vi.mocked(requireAdmin).mockResolvedValue({ user: { id: "other", email: "o@test" } });
    expect((await askTake()).status).toBe(404);
  });
});

describe("voice corrections", () => {
  it("keeps the computer's door shut without the right key", async () => {
    expect((await pc({ action: "claim" }, "autre")).status).toBe(401);
    vi.stubEnv("VOICE_STUDIO_WORKER_SECRET", "");
    expect((await pc({ action: "claim" }, "")).status).toBe(401);
    expect((await ask()).status).toBe(409);
  });

  it("sends the computer the line, the same person's voice and three places to put the takes", async () => {
    expect((await ask()).status).toBe(200);
    const { job } = (await pc({ action: "claim" })).body;
    expect(job).toMatchObject({ kind: "takes", request: { text: "Ils utilisent des algorithmes", from: 16.8, to: 23.9, seed: 1, video_url: "https://r2.test/v1.mp4", ref: { text: "Texte 1", from: 5.45, to: 13.1 } } });
    expect(job.uploads).toHaveLength(3);
    expect((await pc({ action: "claim" })).body.job).toBeNull(); // never given twice
  });

  it("works the same for the other person", async () => {
    await ask(0);
    expect((await pc({ action: "claim" })).body.job.request.ref.text).toBe("Texte 2");
  });

  it("replaces the block's video only once kept, and puts the original back", async () => {
    await ask();
    const { id } = await makeTakes();
    expect(block().video_url).toBe("https://r2.test/v1.mp4");
    const { job } = await keepIt(id);
    expect(job).toMatchObject({ kind: "save", video_url: "https://r2.test/v1.mp4", at: 17.25 });
    expect(block().video_url).toContain("-voix-");
    const back = await page({ action: "restore" });
    expect(back.body.corrected).toBe(false);
    expect(block().video_url).toBe("https://r2.test/v1.mp4");
    expect((await page({ action: "restore" })).status).toBe(409);
  });

  it("adds a second line over the first, and starts a line again from before its own correction", async () => {
    await ask(); const first = (await makeTakes()).id; await keepIt(first);
    const one = block().video_url;
    await ask(0); const second = (await makeTakes(0.4, 5.1)).id;
    expect((await keepIt(second, { from: 0.4, to: 5.1 })).job.video_url).toBe(one);
    // Laying the same line differently must not pile up on itself.
    expect((await keepIt(second, { from: 0.4, to: 5.1, shift: 0.1 })).job.video_url).toBe(one);
    await page({ action: "restore" });
    expect(block().video_url).toBe("https://r2.test/v1.mp4");
  });

  it("asks for new takes, not the same ones again", async () => {
    await ask(); await makeTakes(); await ask();
    expect((await pc({ action: "claim" })).body.job.request.seed).toBe(4);
  });

  it("replaces nothing when the block was made again meanwhile", async () => {
    await ask(); const { id } = await makeTakes();
    await page(keepBody(id));
    const { job } = (await pc({ action: "claim" })).body;
    Object.assign(block(), { attempt: 2, video_url: "https://r2.test/v2.mp4" });
    await pc({ action: "saved", id, claim_id: job.claim_id });
    expect(block().video_url).toBe("https://r2.test/v2.mp4");
    expect(downloadAndUploadToR2).not.toHaveBeenCalled();
    expect(db.voice_fixes[0]).toMatchObject({ status: "ready", error_message: expect.stringContaining("rien n'a été remplacé") });
  });

  it("refuses while the final video is being joined, and two jobs on one block", async () => {
    await ask();
    expect((await ask()).status).toBe(409);
    db.podcast_multishot_runs[0].status = "assembling";
    expect((await ask(0)).body.error).toContain("montage final");
  });

  it("takes over from a computer gone silent, and ignores it if it comes back", async () => {
    await ask();
    const old = (await pc({ action: "claim" })).body.job;
    db.voice_fixes[0].updated_at = new Date(Date.now() - 11 * 60_000).toISOString();
    const next = (await pc({ action: "claim" })).body.job;
    expect(next.id).toBe(old.id);
    expect((await pc({ action: "progress", id: old.id, claim_id: old.claim_id, progress: 50 })).status).toBe(409);
    expect((await pc({ action: "progress", id: next.id, claim_id: next.claim_id, progress: 50 })).status).toBe(200);
  });

  it("gives up after three silent tries", async () => {
    await ask();
    for (let i = 0; i < 3; i++) { await pc({ action: "claim" }); db.voice_fixes[0].updated_at = new Date(0).toISOString(); }
    expect((await pc({ action: "claim" })).body.job).toBeNull();
    expect(db.voice_fixes[0].status).toBe("failed");
  });

  it("keeps the takes when their recording fails or is given up", async () => {
    await ask(); const { id } = await makeTakes();
    await page(keepBody(id));
    const { job } = (await pc({ action: "claim" })).body;
    await pc({ action: "failed", id, claim_id: job.claim_id, error: "Disque plein" });
    expect(db.voice_fixes[0]).toMatchObject({ status: "ready", error_message: "Disque plein" });
    await page(keepBody(id));
    await page({ action: "cancel", id });
    expect(db.voice_fixes[0].status).toBe("ready");
  });

  it("shows nothing of another administrator's run", async () => {
    vi.mocked(requireAdmin).mockResolvedValue({ user: { id: "other", email: "o@test" } });
    expect((await ask()).status).toBe(404);
    expect((await GET({ url: "http://x/?run_id=run&block=0" } as never)).status).toBe(404);
  });

  it("never tells the page where files are kept", async () => {
    await ask(); await makeTakes();
    const r = await GET({ url: "http://x/?run_id=run&block=0" } as never);
    expect(JSON.stringify(await r.json())).not.toContain(".wav");
  });
});
