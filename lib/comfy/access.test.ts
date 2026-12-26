import { describe, expect, it } from "vitest";
import { accessView, parseAccessPatch } from "./access";
import { accessSlug } from "./access-engines";

const now = Date.parse("2026-12-26T12:00:00Z");
const gate = { enabled: true, expires_at: "2027-12-26T00:00:00Z", remaining_runs: 100, unlimited_runs: false, monthly_alert_usd: "0.70" };
const usage = { month: "2026-12", today_seconds: 273, month_seconds: 273, previous_month_seconds: 0, month_runs: 1, running: 0 };

describe("engine access settings", () => {
  it("estimates the spending from GPU seconds and alerts at the threshold", () => {
    expect(accessView("modeljutsu", gate, usage).spend).toEqual({ today_usd: 0.71, month_usd: 0.71, previous_month_usd: 0, month_runs: 1, running: false });
    expect(accessView("modeljutsu", gate, usage).alert).toBe(true);
    expect(accessView("modeljutsu", { ...gate, monthly_alert_usd: 50 }, usage).alert).toBe(false);
    expect(accessView("modeljutsu", { ...gate, monthly_alert_usd: null }, usage).alert).toBe(false);
  });
  it("uses the measured price of each engine", () => {
    const month = (slug: Parameters<typeof accessView>[0], month_seconds: number) => accessView(slug, gate, { ...usage, month_seconds }).spend.month_usd;
    expect(month("minimax-h3", 323)).toBe(0.52);
    expect(month("moss-image", 41.3)).toBe(0.06);
  });
  it("knows its engines only", () => {
    expect(accessSlug("moss-image")).toBe("moss-image");
    for (const value of [null, "", "toString", "other"]) expect(accessSlug(value)).toBeNull();
  });
  it("accepts an end date, a number of runs, no limit and an alert", () => {
    expect(parseAccessPatch({ expires_on: "2028-06-30", remaining_runs: 250, unlimited_runs: true, monthly_alert_usd: 80 }, now)).toEqual({
      expires_at: "2028-06-30T23:59:59.000Z", remaining_runs: 250, unlimited_runs: true, monthly_alert_usd: 80, alert_sent_month: null });
    expect(parseAccessPatch({ monthly_alert_usd: null }, now).monthly_alert_usd).toBeNull();
  });
  it.each([{}, null, [], { allowed_user_id: "x" }, { licence_confirmed_at: "x" }, { remaining_runs: -1 }, { remaining_runs: 1.5 }, { remaining_runs: null },
    { expires_on: "2026-12-25" }, { expires_on: "2027-02-31" }, { expires_on: "2099-01-01" }, { expires_on: "" }, { monthly_alert_usd: 0 }, { enabled: "true" }])(
    "refuses %j", body => { expect(() => parseAccessPatch(body, now)).toThrow(); });
});
