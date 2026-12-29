import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const uploaded = vi.hoisted(() => vi.fn(async () => ({ error: null as unknown })));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl: uploaded }) } }) }));
import type { RenderRequest, RunView } from "@/lib/simplijutsu/config";
import type { StudioEngine } from "./engine";
import { createServerEngine, stateOf } from "./server-engine";

const request = { mode: "things", parts: 2 } as RenderRequest;
const run = (patch: Partial<RunView>): RunView => ({ id: "r1", status: "running", progress: { part: 2, parts: 2, percent: 40 }, error_code: null, created_at: "", elapsed_ms: 9_000, ...patch });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe("the real engine behind the studio", () => {
  let engine: StudioEngine;
  let answers: (() => Response | Promise<Response>)[];
  const calls: [string, RequestInit | undefined][] = [];
  beforeEach(() => {
    vi.useFakeTimers(); calls.length = 0; answers = []; uploaded.mockClear();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { calls.push([url, init]); return answers.shift()!(); });
    engine = createServerEngine();
  });
  afterEach(() => { engine.dispose(); vi.unstubAllGlobals(); vi.useRealTimers(); });
  const flush = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

  it("reads a run as their page expects it", () => {
    expect(stateOf(run({}))).toMatchObject({ status: "running", pass: 2, passes: 2, chunkProgress: 40, cancellable: true, elapsedMs: 9_000 });
    expect(stateOf(run({ progress: null }))).toMatchObject({ pass: 1, chunkProgress: 0, phaseLabel: expect.stringContaining("Préparation") });
    expect(stateOf(run({ status: "done" }))).toMatchObject({ status: "done", resultPath: "run:r1", cancellable: false });
    expect(stateOf(run({ status: "failed", error_code: "OOM" }))).toMatchObject({ status: "failed", pass: 2, error: { code: "OOM" } });
    expect(stateOf(run({ status: "expired", error_code: "TIMEOUT", progress: null }))).toMatchObject({ status: "failed", pass: 0, error: { code: "TIMEOUT" } });
  });

  it("follows a render to its end, through a network failure, then stops asking", async () => {
    answers = [() => json({ run_id: "r1" }, 202), () => json(run({})), () => { throw new TypeError("offline"); }, () => json(run({ status: "done" }))];
    expect(await engine.start(request)).toBe("r1");
    expect(engine.getRun("r1")).toMatchObject({ status: "queued", passes: 2 });
    await flush();
    expect(engine.getRun("r1")).toMatchObject({ status: "running", pass: 2 });
    await flush(3_000);
    expect(engine.getRun("r1")?.status).toBe("running");
    await flush(3_000);
    expect(engine.getRun("r1")?.status).toBe("done");
    engine.watch("r1"); await flush(10_000);
    expect(calls).toHaveLength(4);
  });

  it("sends the same key again when no answer came, never after a refusal", async () => {
    answers = [() => { throw new TypeError("offline"); }, () => json({ run_id: "r1" }, 202), () => json(run({}))];
    await engine.start(request);
    expect(calls[0][1]?.body).toBe(calls[1][1]?.body);
    engine.dispose(); calls.length = 0;
    answers = [() => json({ code: "busy", error: "Un autre" }, 409)];
    await expect(engine.start(request)).rejects.toMatchObject({ code: "busy", message: "Un autre" });
    expect(calls).toHaveLength(1);
  });

  it("picks up a run from an earlier visit, and says when it is gone", async () => {
    answers = [() => json({ code: "lost" }, 404)];
    expect(engine.getRun("old")).toBeNull();
    engine.watch("old"); engine.watch("old"); await flush();
    expect(engine.getRun("old")?.status).toBe("lost");
    expect(calls).toHaveLength(1);
  });

  it("cancels on the server, and keeps following when that failed", async () => {
    answers = [() => json({ run_id: "r1" }, 202), () => json(run({})), () => json({ code: "failed" }, 409), () => json(run({ status: "done" }))];
    await engine.start(request); await flush();
    await expect(engine.cancel("r1")).rejects.toThrow();
    await flush(3_000);
    expect(engine.getRun("r1")?.status).toBe("done");
    answers = [() => json({ cancelled: true })];
    await engine.cancel("r1");
    expect(engine.getRun("r1")?.status).toBe("cancelled");
  });

  it("sends files straight to private storage and shows them from here", async () => {
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:1" }));
    answers = [() => json({ bucket: "b", path: "o/simplijutsu/a.png", token: "t" }), () => json({ bucket: "b", path: "p", token: "t" })];
    const file = new File(["x"], "a.png", { type: "image/png" });
    expect(await engine.addFile(file)).toBe("o/simplijutsu/a.png");
    expect(engine.mediaUrl("o/simplijutsu/a.png")).toBe("blob:1");
    expect(engine.mediaUrl("other visit.png")).toBe("/api/admin/simplijutsu/media?path=other%20visit.png");
    expect(engine.downloadUrl("run:r1")).toBe("/api/admin/simplijutsu/media?run=r1&download=1");
    uploaded.mockResolvedValueOnce({ error: { message: "x" } });
    await expect(engine.addFile(file)).rejects.toMatchObject({ code: "media_failed" });
  });
});
