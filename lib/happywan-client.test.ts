import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { happyWanProvider, pollHappyWan, submitHappyWan } from "./happywan-client";

const Q = "https://queue.fal.run/alibaba/happy-wan/requests/r1";
const input = { prompt: "p", imageUrls: ["https://i"], audioUrls: ["https://a"], seconds: 30, aspectRatio: "16:9" as const };
const task = { statusUrl: `${Q}/status`, responseUrl: Q };
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => { vi.stubEnv("HAPPYWAN_PROVIDER", "fal"); vi.stubEnv("FAL_KEY", "test-key"); vi.stubGlobal("fetch", fetchMock); fetchMock.mockReset(); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("submitHappyWan", () => {
  it("always asks for 480p: the provider's default is 1080p, four times the price", async () => {
    fetchMock.mockResolvedValue(json({ request_id: "r1", status_url: `${Q}/status`, response_url: Q }));
    await expect(submitHappyWan(input)).resolves.toEqual({ requestId: "r1", ...task });
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent).toMatchObject({ resolution: "480p", duration: 30, aspect_ratio: "16:9", audio: true });
  });
  it.each([[400, "no"], [402, "no"], [422, "no"], [429, "no"], [408, "unknown"], [500, "unknown"], [503, "unknown"]])("HTTP %i: charged = %s", async (status, charged) => {
    fetchMock.mockResolvedValue(json({ detail: "x" }, status as number));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged });
  });
  it("treats a timeout or an unreadable answer as possibly billed", async () => {
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "unknown" });
    fetchMock.mockResolvedValueOnce(json({ request_id: "r1", status_url: "https://evil.test/status", response_url: Q }));
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "unknown" });
  });
  it("sends nothing without a key", async () => {
    vi.stubEnv("FAL_KEY", "");
    await expect(submitHappyWan(input)).rejects.toMatchObject({ charged: "no" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("pollHappyWan", () => {
  it("never sends the key to another host", async () => {
    await expect(pollHappyWan({ ...task, statusUrl: "https://evil.test/x" })).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("reads processing, ready and failed", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "IN_PROGRESS" }, 202));
    expect(await pollHappyWan(task)).toEqual({ status: "processing" });
    fetchMock.mockResolvedValueOnce(json({ status: "COMPLETED" })).mockResolvedValueOnce(json({ video: { url: "https://v3.fal.media/a.mp4" } }));
    expect(await pollHappyWan(task)).toEqual({ status: "ready", videoUrl: "https://v3.fal.media/a.mp4" });
    fetchMock.mockResolvedValueOnce(json({ status: "COMPLETED" })).mockResolvedValueOnce(json({ detail: "blocked" }, 422));
    expect(await pollHappyWan(task)).toMatchObject({ status: "failed" });
  });
  it("throws on a hiccup instead of declaring a paid block lost", async () => {
    fetchMock.mockResolvedValueOnce(json({}, 503));
    await expect(pollHappyWan(task)).rejects.toThrow();
    fetchMock.mockResolvedValueOnce(json({ status: "COMPLETED" })).mockResolvedValueOnce(json({}, 502));
    await expect(pollHappyWan(task)).rejects.toThrow();
  });
  it("refuses a video hosted elsewhere", async () => {
    fetchMock.mockResolvedValueOnce(json({ status: "COMPLETED" })).mockResolvedValueOnce(json({ video: { url: "https://fal.media.evil.test/a.mp4" } }));
    expect(await pollHappyWan(task)).toMatchObject({ status: "failed" });
  });
});

describe("happyWanProvider", () => {
  it("defaults to MuAPI, and only accepts known names", () => {
    vi.stubEnv("HAPPYWAN_PROVIDER", "");
    expect(happyWanProvider()).toBe("muapi");
    vi.stubEnv("HAPPYWAN_PROVIDER", "openai");
    expect(happyWanProvider()).toBe("muapi");
    vi.stubEnv("HAPPYWAN_PROVIDER", "fal");
    expect(happyWanProvider()).toBe("fal");
  });
});
