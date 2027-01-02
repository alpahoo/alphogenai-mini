import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { packImageProviders, pollCommerceImage, startCommerceImage } from "@/lib/commerce-image-provider";

const uploadBufferToR2 = vi.hoisted(() => vi.fn());
vi.mock("@/lib/r2", () => ({ uploadBufferToR2 }));

const PHOTO = "https://cdn.example.com/product.jpg";
const input = { prompt: "A bottle on white", images: [PHOTO] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const calls: { url: string; body: Record<string, never> }[] = [];

/** Answers by host; every request is recorded. */
function answer(hosts: Record<string, () => Response | Promise<Response>>) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : {} });
    const handler = hosts[new URL(url).host];
    if (!handler) throw new Error(`unexpected call to ${url}`);
    return handler();
  }));
}
const hosts = () => calls.map(call => new URL(call.url).host);

beforeEach(() => {
  calls.length = 0;
  for (const name of ["MUAPI_ENV", "MUAPI_SANDBOX_API_KEY", "MU_API_KEY"]) vi.stubEnv(name, "");
  vi.stubEnv("KIE_API_KEY", "kie");
  vi.stubEnv("LAOZHANG_API_KEY", "lao");
  vi.stubEnv("MUAPI_API_KEY", "mu");
  uploadBufferToR2.mockReset().mockImplementation(async (_buffer: Buffer, key: string) => `https://r2.example.com/${key}`);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("pack pictures: who makes them", () => {
  it("uses Kie, then LaoZhang, then MuAPI, and skips providers without a key", () => {
    expect(packImageProviders()).toEqual(["kie", "laozhang", "muapi"]);
    expect(packImageProviders({ MUAPI_API_KEY: "mu" })).toEqual(["muapi"]);
    expect(packImageProviders({})).toEqual([]);
  });

  it("starts on Kie with one square 1K picture", async () => {
    answer({ "api.kie.ai": () => json({ code: 200, data: { taskId: "abc_1" } }) });
    await expect(startCommerceImage(input)).resolves.toBe("kie:abc_1");
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toEqual({
      model: "nano-banana-3",
      input: { prompt: input.prompt, image_input: [PHOTO], aspect_ratio: "1:1", resolution: "1K" },
    });
  });

  it("falls back to LaoZhang when Kie has no credits left, and stores the picture it returns", async () => {
    const png = (await sharp({ create: { width: 8, height: 8, channels: 3, background: "#fff" } }).png().toBuffer()).toString("base64");
    answer({
      "api.kie.ai": () => json({ code: 402, msg: "insufficient credits" }),
      "cdn.example.com": () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } }),
      "api.laozhang.ai": () => json({ candidates: [{ content: { parts: [{ thought: true, inlineData: { data: "AAAA" } }, { inlineData: { data: png } }] } }] }),
    });
    const taskId = await startCommerceImage(input);
    expect(hosts()).toEqual(["api.kie.ai", "cdn.example.com", "api.laozhang.ai"]);
    expect(taskId).toMatch(/^laozhang:https:\/\/r2\.example\.com\/packs\/laozhang\/[\w-]+\.jpg$/);
    expect(taskId.length).toBeLessThanOrEqual(300);
    await expect(pollCommerceImage(taskId)).resolves.toEqual({ status: "ready", url: taskId.slice(9) });
  });

  it("never pays twice: silence, a 5xx or an unknown code stops the chain", async () => {
    for (const kie of [() => { throw new Error("timeout"); }, () => json({}, 503), () => json({ code: 500 }), () => json({ code: 200, data: {} })]) {
      calls.length = 0;
      answer({ "api.kie.ai": kie });
      await expect(startCommerceImage(input)).rejects.toThrow(/Kie/);
      expect(hosts()).toEqual(["api.kie.ai"]);
    }
  });

  it("does not ask a third provider after LaoZhang billed a refusal", async () => {
    answer({
      "api.kie.ai": () => json({ code: 402 }),
      "cdn.example.com": () => new Response(new Uint8Array([1]), { headers: { "content-type": "image/png" } }),
      "api.laozhang.ai": () => json({ candidates: [] }),
    });
    await expect(startCommerceImage(input)).rejects.toThrow("no picture");
    expect(hosts()).not.toContain("api.muapi.ai");
  });

  it("changes hands when the person tries a failed picture again", async () => {
    vi.stubEnv("LAOZHANG_API_KEY", "");
    answer({ "api.muapi.ai": () => json({ request_id: "mu-1" }) });
    await expect(startCommerceImage({ ...input, failedTaskId: "kie:abc" })).resolves.toBe("mu-1");
  });

  it("refuses a source photo on a private address without calling LaoZhang", async () => {
    vi.stubEnv("KIE_API_KEY", "");
    vi.stubEnv("MUAPI_API_KEY", "");
    answer({});
    await expect(startCommerceImage({ ...input, images: ["http://127.0.0.1/a.jpg"] })).rejects.toThrow("source photo address");
    expect(calls).toHaveLength(0);
  });
});

describe("pack pictures: reading the result", () => {
  it("reads Kie states", async () => {
    const poll = (data: unknown, code = 200) => { answer({ "api.kie.ai": () => json({ code, data }) }); return pollCommerceImage("kie:abc"); };
    await expect(poll({ state: "generating" })).resolves.toEqual({ status: "processing" });
    await expect(poll({ state: "success", resultJson: JSON.stringify({ resultUrls: ["https://file.kie.ai/a.png"] }) }))
      .resolves.toEqual({ status: "ready", url: "https://file.kie.ai/a.png" });
    await expect(poll({ state: "fail", failMsg: "x" })).resolves.toMatchObject({ status: "failed" });
    await expect(poll({ state: "success", resultJson: "{}" })).resolves.toMatchObject({ status: "failed" });
    await expect(poll(null, 500)).resolves.toEqual({ status: "processing" });
    expect(calls[0].url).toBe("https://api.kie.ai/api/v1/jobs/recordInfo?taskId=abc");
  });

  it("still reads the packs started on MuAPI before the change", async () => {
    answer({ "api.muapi.ai": () => json({ status: "completed", outputs: ["https://cdn.muapi.ai/a.jpg"] }) });
    await expect(pollCommerceImage("0b95a147-old")).resolves.toEqual({ status: "ready", url: "https://cdn.muapi.ai/a.jpg" });
  });
});
