import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@/lib/happywan-muapi", () => ({ muapiKeyIsTest: vi.fn(async () => false) }));
import { muapiKeyIsTest } from "@/lib/happywan-muapi";
import { PaintError, downloadPainting, pollPainting, submitPainting } from "./painters";

const input = { id: "11111111-1111-4111-8111-111111111111", prompt: "Edit <Picture 1>", width: 960, height: 1664, images: [1, 2, 3].map(n => ({ png: Buffer.from(`p${n}`), url: `https://files.example.com/${n}.png` })) };
const fetchMock = vi.fn();
const answer = (body: unknown, status = 200) => fetchMock.mockResolvedValueOnce(new Response(typeof body === "string" ? body : JSON.stringify(body), { status }));
const sent = () => ({ url: fetchMock.mock.calls[0][0] as string, init: fetchMock.mock.calls[0][1] as RequestInit, body: JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) });
const refusal = async (work: Promise<unknown>) => { try { await work; } catch (e) { return e as PaintError; } throw new Error("no error"); };

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal("fetch", fetchMock); vi.stubEnv("METASO_API_KEY", "k1"); vi.stubEnv("MUAPI_API_KEY", "k2"); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("picture editors", () => {
  it("sends Metaso the three pictures in order, with our id as idempotency key", async () => {
    answer({ task_id: "2137588038879559680" });
    expect(await submitPainting("metaso", input)).toBe("2137588038879559680");
    const { url, init, body } = sent();
    expect(url).toBe("https://metaso.cn/api/minimax/v2/image_generation");
    expect((init.headers as Record<string, string>)["Idempotency-Key"]).toBe(input.id);
    expect(body).toMatchObject({ model: "MiniMax-H3-Image", size: "960x1664", enhance_prompt: false, output_format: "png" });
    expect(body.images[0].image_url).toBe(`data:image/png;base64,${Buffer.from("p1").toString("base64")}`);
  });
  it("sends MuAPI addresses, and never uses a test key", async () => {
    answer({ request_id: "abc-1" });
    expect(await submitPainting("muapi", input)).toBe("abc-1");
    expect(sent().body.images_list).toEqual(input.images.map(i => i.url));
    vi.mocked(muapiKeyIsTest).mockResolvedValueOnce(true); fetchMock.mockClear();
    expect((await refusal(submitPainting("muapi", input))).sent).toBe("no");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("tells a refusal from an unclear answer, and sends only once", async () => {
    answer({ error: { code: "image_trial_exhausted" } }, 402);
    const exhausted = await refusal(submitPainting("metaso", input));
    expect([exhausted.sent, exhausted.message]).toEqual(["no", expect.stringContaining("épuisées")]);
    for (const [body, status] of [["oops", 200], [{}, 502]] as const) { answer(body, status); expect((await refusal(submitPainting("metaso", input))).sent).toBe("unknown"); }
    fetchMock.mockRejectedValueOnce(new Error("timeout"));
    expect((await refusal(submitPainting("metaso", input))).sent).toBe("unknown");
    expect(fetchMock).toHaveBeenCalledTimes(4);
    vi.stubEnv("METASO_API_KEY", "");
    expect((await refusal(submitPainting("metaso", input))).sent).toBe("no");
  });
  it("reads each provider's result", async () => {
    answer({ task: { status: "running" } });
    expect(await pollPainting("metaso", "1")).toEqual({ status: "processing" });
    answer({ task: { status: "succeeded", content: { url: "https://metaso.cn/f/1.png?signature=x" } } });
    expect(await pollPainting("metaso", "1")).toEqual({ status: "ready", url: "https://metaso.cn/f/1.png?signature=x" });
    answer({ status: "completed", outputs: ["https://cdn.muapi.ai/1.png"] });
    expect(await pollPainting("muapi", "a")).toEqual({ status: "ready", url: "https://cdn.muapi.ai/1.png" });
    answer({ status: "completed", outputs: ["http://127.0.0.1/1.png"] });
    expect((await pollPainting("muapi", "a")).status).toBe("failed");
    answer({}, 503);
    await expect(pollPainting("muapi", "a")).rejects.toThrow("503");
    await expect(pollPainting("muapi", "../x")).rejects.toThrow("task id");
    await expect(downloadPainting("http://localhost/x")).rejects.toThrow("address");
  });
});
