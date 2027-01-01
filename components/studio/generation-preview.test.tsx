import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { findModel } from "@/lib/studio/catalog";
import { defaultValues, type StudioManifest } from "@/lib/studio/manifest";
import { generationPreview } from "@/lib/studio/preview";
import { CostSummary, GenerationPreviewCard } from "./generation-preview";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("Cost in words", () => {
  it("gives the measured cost and the amount set aside, never called a bill", () => {
    const t = text(renderToStaticMarkup(<CostSummary loaded cost={{ reservation_usd: 0.45, gpu: "H100", gpu_source: "server_config",
      estimate: { low_usd: 0.06, high_usd: 0.06, measured: true, basis: "Measured on 1 run." } }} />)).replace(/\u00a0/g, " ");
    expect(t).toContain("Coût mesuré : environ 0,06 $");
    expect(t).toContain("0,45 $US sont mis de côté");
    expect(t).toContain("seule la facture Modal fait foi");
  });
  it("never shows a guessed machine or price", () => {
    const t = text(renderToStaticMarkup(<CostSummary loaded cost={{ reservation_usd: 0.45, gpu: null, gpu_source: null, estimate: null }} />));
    expect(t).toContain("Coût non connu");
    expect(t).not.toMatch(/L40S|H100|estimé/);
  });
});

describe("What will be sent", () => {
  it("lists the workflow, the output and what differs from the starting settings", () => {
    const moss = findModel("moss-image")!; const m = moss.manifest as StudioManifest;
    const p = generationPreview(moss, m, { ...defaultValues(m), prompt: "A mug", steps: 30 }, null);
    const t = text(renderToStaticMarkup(<GenerationPreviewCard preview={p} version="MOSS-Image, version 1" />));
    expect(t).toContain("t2i");
    expect(t).toContain("1024 × 1024 px");
    expect(t).toMatch(/25 → 30/);
  });
});
