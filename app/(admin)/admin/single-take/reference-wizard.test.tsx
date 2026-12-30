import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { bibleWarnings, newEntry, sentImages, type Bible } from "@/lib/single-take-library";
import { BibleCheck, ReferenceWizard, SkippedShots, stepOfKind } from "./reference-wizard";

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const noop = () => {};
const vincent = newEntry("character", "VINCENT");
vincent.shots[0] = { ...vincent.shots[0], url: "https://cdn.test/v.png", note: "his face" };
const glass = newEntry("prop", "glass");
glass.shots[0] = { ...glass.shots[0], url: "https://cdn.test/g.png", skip: true };
const bible: Bible = { project: "Porte 12", entries: [vincent, glass] };

const wizard = (step: number) => text(renderToStaticMarkup(
  <ReferenceWizard bible={bible} onChange={noop} step={step} onStep={noop} onDone={noop} upload={async () => null} busy={false} voices={<p>VOICES FIELD</p>} voiceCount={0} />));

describe("Reference wizard", () => {
  it("explains each step, with the lesson of the shoot, and never requires it", () => {
    const t = wizard(stepOfKind("character"));
    expect(t).toContain("Each character, from every angle");
    expect(t).toContain("From the shoot: a hand came out lighter than the face");
    expect(t).toContain("recommended, not required");
    expect(t).toContain("Skip this step");
    expect(t).toContain("@VINCENT");
    expect(t).toContain("2 / 8 images");
  });

  it("shows the suggested boxes of each entry", () => {
    const html = renderToStaticMarkup(<ReferenceWizard bible={bible} onChange={noop} step={1} onStep={noop} onDone={noop} upload={async () => null} busy={false} voices={null} voiceCount={0} />);
    for (const label of ["Front", "3/4", "Profile", "Full body", "Hands"]) expect(html).toContain(`aria-label="VINCENT, ${label}: what to take from it"`);
    expect(html).toContain('src="https://cdn.test/v.png"');
  });

  it("puts the voices field of the page in the last step, which leads to the review", () => {
    const t = wizard(stepOfKind("character") + 4);
    expect(t).toContain("VOICES FIELD");
    expect(t).toContain("Write the script and review");
    expect(t).not.toContain("Skip this step");
  });
});

describe("Bible check", () => {
  const script = "0-4s: VINCENT holds a @glass. The radio crackles.";
  const check = (otherImages: number, active = true) => text(renderToStaticMarkup(
    <BibleCheck warnings={bibleWarnings(bible, script)} images={sentImages(bible, script)} otherImages={otherImages} max={10} active={active} onFix={noop} onSkip={noop} />));

  it("lists the images sent, numbered, and what has no reference", () => {
    const t = check(0);
    expect(t).toContain("Image1 VINCENT, front");
    expect(t).not.toContain("glass, alone"); // left out of this take
    expect(t).toContain('"radio" (0-4s) has no reference');
    expect(t).toContain("Add radio to the bible");
  });

  it("stops at the model's limit, and only advises below it", () => {
    expect(check(10)).toContain("the model takes 10 at most");
    expect(check(3)).toContain("The take judged perfect had 3");
    expect(check(1)).not.toContain("judged perfect");
  });

  it("says the bible is a memo when the mode sends no reference", () => {
    const t = check(0, false);
    expect(t).toContain("the bible is a memo here");
    expect(t).not.toContain("Image1");
  });

  it("offers to bring back an image left out", () => {
    expect(text(renderToStaticMarkup(<SkippedShots bible={bible} onSkip={noop} />))).toContain("glass, alone ↺");
  });
});
