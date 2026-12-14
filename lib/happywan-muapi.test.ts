import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollHappyWan, submitHappyWan } from "./happywan-client";
import { looksLikeImage, resetMuapiKeyCache } from "./happywan-muapi";

const RESULT = "https://api.muapi.ai/api/v1/predictions/req-1/result";
const input = { prompt: "Image 1 wide. Audio 2 voice.", imageUrls: ["https://i"], audioUrls: ["https://a"], seconds: 10, aspectRatio: "16:9" as const };
const task = { statusUrl: RESULT, responseUrl: RESULT };
const fetchMock = vi.fn();
let keyIsTest: boolean | "down" = false;
const keyInfoCalls = vi.fn();
/** /key/info is answered here, so fetchMock only sees the generation calls. */
const routedFetch = (url: string, init?: RequestInit) => {
  if (url === "https://api.muapi.ai/api/v1/key/info") {
    keyInfoCalls(init);
    return Promise.resolve(keyIsTest === "down" ? new Response("", { status: 503 }) : new Response(JSON.stringify({ is_test: keyIsTest })));
  }
  return fetchMock(url, init);
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  vi.stubEnv("HAPPYWAN_PROVIDER", "muapi");
  vi.stubEnv("MUAPI_API_KEY", "mu-test");
  vi.stubGlobal("fetch", routedFetch);
  fetchMock.mockReset(); keyInfoCalls.mockReset(); keyIsTest = false; resetMuapiKeyCache();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("submitHappyWan with HAPPYWAN_PROVIDER=muapi", () => {
  it("asks MuAPI for 480p (its default is 720p, twice the price)", async () => {
    fetchMock.mockResolvedValue(json({ request_id: "req-1", status: "processing" }));
    await expect(submitHappyWan(input)).resolves.toEqual({ requestId: "req-1", ...task });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.muapi.ai/api/v1/happywan-reference-to-video");
    expect(init.headers["x-api-key"]).toBe("mu-test");
    expect(JSON.parse(init.body)).toEqual({
      prompt: "Image1 wide. Audio2 voice.", images_list: ["https://i"], audios_list: ["https://a"],
      resolution: "480p", aspect_ratio: "16:9", duration: 10, audio: true,
    });
  });
  it.each([[400, "no"], [402, "no"], [422, "no"], [429, "no"], [408, "unknown"], [500, "unknown"], [504, "unknown"]])(
    "HTTP %i: charged = %s", async (status, charged) => {
      fetchMock.mockResolvedValue(json({ detail: "x" }, status as number));
      await expect(submitHappyWan(input)).rejects.toMatchObject({ charged });
    });
  it("treats a timeout or an answer without request id as possibly billed", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "unknown" });
    fetchMock.mockResolvedValueOnce(json({ status: "processing" }));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "unknown" });
    fetchMock.mockResolvedValueOnce(json({ request_id: "../../evil" }));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "unknown" });
  });
  it("refuses a MuAPI test key before sending (it only returns a fake image)", async () => {
    keyIsTest = true;
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "no", message: expect.stringContaining("TEST key") });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(keyInfoCalls.mock.calls[0][0].headers["x-api-key"]).toBe("mu-test");
  });
  it("still sends when the key check is unavailable, and checks a key only once", async () => {
    keyIsTest = "down";
    fetchMock.mockImplementation(async () => json({ request_id: "req-1" }));
    await expect(submitHappyWan(input)).resolves.toMatchObject({ requestId: "req-1" });
    keyIsTest = false;
    await submitHappyWan(input); await submitHappyWan(input);
    expect(keyInfoCalls).toHaveBeenCalledTimes(2); // "down" is not cached, the answer is
  });
  it("sends nothing without a key", async () => {
    vi.stubEnv("MUAPI_API_KEY", "");
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "no" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("pollHappyWan on a MuAPI task", () => {
  it("reads processing, completed, failed and cancelled", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "queued" }));
    expect(await pollHappyWan(task)).toEqual({ status: "processing" });
    fetchMock.mockResolvedValueOnce(json({ status: "completed", outputs: ["https://cdn.muapi.ai/v.mp4"] }));
    expect(await pollHappyWan(task)).toEqual({ status: "ready", videoUrl: "https://cdn.muapi.ai/v.mp4" });
    fetchMock.mockResolvedValueOnce(json({ status: "failed", error: "moderation" }));
    expect(await pollHappyWan(task)).toEqual({ status: "failed", error: "MuAPI failed: moderation" });
    fetchMock.mockResolvedValueOnce(json({ status: "cancelled" }));
    expect(await pollHappyWan(task)).toMatchObject({ status: "failed" });
    expect(fetchMock.mock.calls[0][0]).toBe(RESULT);
    expect(fetchMock.mock.calls[0][1].headers["x-api-key"]).toBe("mu-test");
  });
  it("still polls a MuAPI task after switching provider", async () => {
    vi.stubEnv("HAPPYWAN_PROVIDER", "fal");
    fetchMock.mockResolvedValueOnce(json({ status: "processing" }));
    expect(await pollHappyWan(task)).toEqual({ status: "processing" });
  });
  it("throws on a hiccup instead of declaring a paid block lost", async () => {
    for (const status of [502, 429, 401]) {
      fetchMock.mockResolvedValueOnce(json({}, status));
      await expect(pollHappyWan(task)).rejects.toThrow();
    }
  });
  it("never accepts an image as a video block", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "completed", outputs: ["https://cdn.muapi.ai/assets/fac35a2c.avif"] }));
    expect(await pollHappyWan(task)).toMatchObject({ status: "failed", error: expect.stringContaining("image") });
    expect(looksLikeImage("https://cdn.muapi.ai/a/b.PNG?x=1")).toBe(true);
    expect(looksLikeImage("https://cdn.muapi.ai/a/b.mp4")).toBe(false);
    expect(looksLikeImage("https://cdn.muapi.ai/a/avif-video")).toBe(false);
  });
  it("never sends the key elsewhere, and refuses a private video address", async () => {
    await expect(pollHappyWan({ statusUrl: "https://api.muapi.ai/api/v1/keys", responseUrl: "" })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValueOnce(json({ status: "completed", outputs: ["https://10.0.0.1/v.mp4"] }));
    expect(await pollHappyWan(task)).toMatchObject({ status: "failed" });
  });
});
