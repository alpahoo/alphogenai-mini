import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollHappyWan, submitHappyWan } from "./happywan-client";
import { isPublicHttps, toKiePrompt } from "./happywan-kie";

const RECORD = "https://api.kie.ai/api/v1/jobs/recordInfo?taskId=t1";
const input = { prompt: "Image 1 wide. Images 1, 2 and 3 gaze. Audio 2 voice.", imageUrls: ["https://i"], audioUrls: ["https://a"], seconds: 30, aspectRatio: "16:9" as const };
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const record = (data: Record<string, unknown>) => json({ code: 200, msg: "success", data });

beforeEach(() => {
  vi.stubEnv("HAPPYWAN_PROVIDER", "kie");
  vi.stubEnv("KIE_API_KEY", "kie-test");
  vi.stubEnv("FAL_KEY", "fal-test");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("toKiePrompt", () => {
  it("names references the way Kie.ai documents them", () => {
    expect(toKiePrompt(input.prompt)).toBe("Image1 wide. Image1, Image2 and Image3 gaze. Audio2 voice.");
  });
});

describe("submitHappyWan with HAPPYWAN_PROVIDER=kie", () => {
  it("sends 480P to Kie.ai with a Bearer key, never to fal", async () => {
    fetchMock.mockResolvedValue(json({ code: 200, msg: "success", data: { taskId: "t1" } }));
    await expect(submitHappyWan(input)).resolves.toEqual({ requestId: "t1", statusUrl: RECORD, responseUrl: RECORD });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.kie.ai/api/v1/jobs/createTask");
    expect(init.headers.Authorization).toBe("Bearer kie-test");
    const sent = JSON.parse(init.body);
    expect(sent.model).toBe("happywan/video");
    expect(sent.input).toMatchObject({ resolution: "480P", duration: 30, aspect_ratio: "16:9", audio: true });
    expect(sent.input.prompt).toContain("Image1");
  });
  it.each([[402, "no"], [422, "no"], [429, "no"], [401, "no"], [455, "no"], [500, "unknown"], [501, "unknown"]])(
    "body code %i (HTTP 200): charged = %s", async (code, charged) => {
      fetchMock.mockResolvedValue(json({ code, msg: "x" }));
      await expect(submitHappyWan(input)).rejects.toMatchObject({ charged });
    });
  it("treats a timeout or an answer without task id as possibly billed", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "unknown" });
    fetchMock.mockResolvedValueOnce(json({ code: 200, data: {} }));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "unknown" });
    fetchMock.mockResolvedValueOnce(new Response("<html>", { status: 200 }));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "unknown" });
  });
  it("sends nothing without a key", async () => {
    vi.stubEnv("KIE_API_KEY", "");
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "no" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("pollHappyWan on a Kie task", () => {
  const task = { statusUrl: RECORD, responseUrl: RECORD };
  it("reads waiting, success and fail", async () => {
    fetchMock.mockResolvedValueOnce(record({ state: "generating" }));
    expect(await pollHappyWan(task)).toEqual({ status: "processing" });
    fetchMock.mockResolvedValueOnce(record({ state: "success", resultJson: JSON.stringify({ resultUrls: ["https://tempfile.example.com/v.mp4"] }) }));
    expect(await pollHappyWan(task)).toEqual({ status: "ready", videoUrl: "https://tempfile.example.com/v.mp4" });
    fetchMock.mockResolvedValueOnce(record({ state: "fail", failCode: "501", failMsg: "blocked" }));
    expect(await pollHappyWan(task)).toMatchObject({ status: "failed" });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer kie-test");
  });
  it("still polls a Kie task after switching back to fal", async () => {
    vi.stubEnv("HAPPYWAN_PROVIDER", "fal");
    fetchMock.mockResolvedValueOnce(record({ state: "queuing" }));
    expect(await pollHappyWan(task)).toEqual({ status: "processing" });
    expect(fetchMock.mock.calls[0][0]).toBe(RECORD);
  });
  it("throws on a hiccup instead of declaring a paid block lost", async () => {
    fetchMock.mockResolvedValueOnce(json({}, 503));
    await expect(pollHappyWan(task)).rejects.toThrow();
    fetchMock.mockResolvedValueOnce(json({ code: 429, msg: "slow down" }));
    await expect(pollHappyWan(task)).rejects.toThrow();
    fetchMock.mockResolvedValueOnce(json({ code: 500, msg: "oops" }));
    await expect(pollHappyWan(task)).rejects.toThrow();
  });
  it("refuses a private or odd video address", async () => {
    for (const url of ["http://x.com/v.mp4", "https://127.0.0.1/v.mp4", "https://localhost/v.mp4", "https://[::1]/v.mp4", "https://metadata.internal/v"]) {
      expect(isPublicHttps(url)).toBe(false);
    }
    fetchMock.mockResolvedValueOnce(record({ state: "success", resultJson: JSON.stringify({ resultUrls: ["https://169.254.169.254/x"] }) }));
    expect(await pollHappyWan(task)).toMatchObject({ status: "failed" });
  });
});
