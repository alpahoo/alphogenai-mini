import { describe, expect, it } from "vitest";
import { estimatedPercent, fromComfy, fromJob, fromPodcast, fromTake, groupRenders, usualStudioSeconds, usualTakeSeconds, type ComfyRow, type PodcastRow, type RenderItem, type TakeRow } from "./renders";

const T0 = "2026-12-31T10:00:00Z";
const comfy = (patch: Partial<ComfyRow> = {}): ComfyRow => ({
  id: "c", status: "running", error_code: null, runtime: "simplijutsu-video@1", created_at: T0, finished_at: null,
  progress: { part: 2, parts: 2, percent: 50 }, params_effective: { prompt: "la femme", mode: "people", seconds: 10, size: "768p" }, ...patch,
});
const take = (patch: Partial<TakeRow> = {}): TakeRow => ({
  id: "t", status: "processing", seconds: 45, resolution: "720p", cents: 261, billed_cents: null, error_message: null,
  created_at: T0, updated_at: T0, inputs: { scene: "VINCENT at his desk", mode: "references", provider: "metaso" }, ...patch,
});
const podcast = (patch: Partial<PodcastRow> = {}): PodcastRow => ({
  id: "p", status: "active", reserved_cents: 100, error_message: null, created_at: T0, updated_at: T0, podcasts: { title: "Luz" }, podcast_multishot_blocks: [{ status: "ready" }, { status: "planned" }], ...patch,
});

describe("progress", () => {
  it("reads the real progress of our own GPU, all parts together", () => {
    expect(fromComfy(comfy())).toMatchObject({ tool: "Studio Remplacer", state: "running", percent: 75, estimated: false, detail: "Personne · 10 s · 768p" });
  });
  it("says it does not know rather than inventing", () => {
    expect(fromComfy(comfy({ progress: null })).percent).toBeNull();
    expect(fromJob({ id: "j", status: "in_progress", prompt: "x", engine_used: "wan_i2v", error_message: null, created_at: T0, updated_at: T0 })).toMatchObject({ state: "running", percent: null });
  });
  it("estimates « Image et vidéo » from its usual duration, and opens the creation itself", () => {
    const h3 = comfy({ runtime: "h3-video@1", progress: null, params_effective: { prompt: "x", seconds: 5, quality: "turbo" } });
    expect(fromComfy(h3, Date.parse(T0) + 47_500)).toMatchObject({ percent: 45, estimated: true, href: "/admin/studio?model=minimax-h3&run=c" });
    expect(usualStudioSeconds("video", { seconds: 10, quality: "turbo" })).toBe(170);
    expect(usualStudioSeconds("image", {})).toBe(100);
  });
  it("marks a take's progress as estimated, and never finishes it by itself", () => {
    const usual = usualTakeSeconds(45, "720p");
    expect(usual).toBe(1950);
    expect(estimatedPercent(0, usual)).toBe(0);
    expect(estimatedPercent(usual * 500, usual)).toBe(45);
    expect(estimatedPercent(usual * 100_000, usual)).toBe(98);
    expect(fromTake(take(), Date.parse(T0) + 975_000)).toMatchObject({ percent: 45, estimated: true });
  });
});

describe("states", () => {
  it.each([["ready", "done"], ["failed", "failed"], ["uncertain", "check"], ["submitting", "running"]])("take %s is %s", (status, state) => expect(fromTake(take({ status })).state).toBe(state));
  it("explains a failure in words", () => expect(fromComfy(comfy({ status: "failed", error_code: "OOM" })).detail).toContain("Mémoire"));
  it("treats an expired run as a failure", () => expect(fromComfy(comfy({ status: "expired" })).state).toBe("failed"));
  it("shows a podcast that waits for a decision as something to do", () => {
    expect(fromPodcast(podcast())).toMatchObject({ state: "check", percent: null });
    expect(fromPodcast(podcast({ podcast_multishot_blocks: [{ status: "ready" }, { status: "processing" }] }))).toMatchObject({ state: "running", percent: 50 });
    expect(fromPodcast(podcast({ status: "assembling" }))).toMatchObject({ state: "running", percent: null });
  });
});

describe("groupRenders", () => {
  const item = (id: string, patch: Partial<RenderItem>) => ({ ...fromTake(take({ id })), ...patch });
  const items = [item("run", {}), item("new", { state: "done", updated_at: "2026-12-31T12:00:00Z" }), item("old", { state: "done", updated_at: T0 }), item("doubt", { state: "check", updated_at: T0 })];
  const ids = (list: RenderItem[]) => list.map((r) => r.id);
  it("keeps what ended since the last visit, and doubtful takes until they are settled", () => {
    const g = groupRenders(items, { since: "2026-12-31T11:00:00Z", ids: [] });
    expect([ids(g.running), ids(g.waiting), ids(g.finished)]).toEqual([["run"], ["new", "doubt"], ["old"]]);
  });
  it("moves a render once it was opened", () => expect(ids(groupRenders(items, { since: "2026-12-31T11:00:00Z", ids: ["new", "doubt"] }).waiting)).toEqual(["doubt"]));
});

it("opens a podcast on its own run", () => expect(fromPodcast(podcast()).href).toBe("/admin/podcast-multishot?lancement=p"));
