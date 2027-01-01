import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NAV_GROUPS, activeHref } from "./admin-sidebar";

const links = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href));

describe("admin menu", () => {
  it("only links to pages that exist, once each", () => {
    expect(new Set(links).size).toBe(links.length);
    for (const href of links) expect(existsSync(path.resolve("app/(admin)", `.${href}`, "page.tsx")), href).toBe(true);
  });
  it("leaves out the two tools that Remplacer replaces, whose pages still exist", () => {
    for (const page of ["modeljutsu", "remake"]) {
      expect(links).not.toContain(`/admin/studio/${page}`);
      expect(existsSync(path.resolve("app/(admin)/admin/studio", page, "page.tsx"))).toBe(true);
    }
  });
  it("lights up one link: the closest", () => {
    expect(activeHref("/admin/studio/replace")).toBe("/admin/studio/replace");
    expect(activeHref("/admin/studio")).toBe("/admin/studio");
    expect(activeHref("/admin/jobs/42")).toBe("/admin/jobs");
    expect(activeHref("/admin")).toBe("/admin");
    expect(activeHref("/admin/podcast-studio")).toBeUndefined();
  });
});
