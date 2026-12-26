import { describe, expect, it } from "vitest";
import { usdToCents } from "./money";

describe("usdToCents", () => {
  it("is exact for two-decimal amounts given as numbers or numeric strings", () => {
    expect(usdToCents(0.6, "floor")).toBe(60);
    expect(usdToCents(0.6, "ceil")).toBe(60);
    expect(usdToCents("0.40", "ceil")).toBe(40);
    expect(usdToCents(0.61, "floor")).toBe(61);
    expect(usdToCents(1, "floor")).toBe(100);
    expect(usdToCents("0", "ceil")).toBe(0);
  });
  it("rounds sub-cent values conservatively (budget down, commitments up)", () => {
    expect(usdToCents("0.6049", "floor")).toBe(60);
    expect(usdToCents("0.4001", "ceil")).toBe(41);
  });
  it("rejects invalid or negative values", () => {
    for (const v of [null, undefined, "", "abc", -0.1, Number.NaN, Number.POSITIVE_INFINITY, {}]) {
      expect(usdToCents(v, "floor")).toBeNull();
    }
  });
});
