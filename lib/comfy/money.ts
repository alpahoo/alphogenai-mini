/**
 * Exact USD arithmetic for the amounts shown next to the GPU gates, in integer cents.
 * Postgres `numeric` is exact, JavaScript doubles are not (0.60 - 0.40 < 0.20).
 */

/** Decimal string of a numeric value without exponent notation, or null if not a finite, non-negative number. */
function decimalString(value: unknown): string | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return null;
    // toFixed gives the shortest correctly rounded decimal expansion at that precision (no exponent).
    return value.toFixed(10);
  }
  if (typeof value === "string") {
    const s = value.trim();
    if (/^\d+(\.\d+)?$/.test(s)) return s;
    const n = Number(s);
    return s !== "" && Number.isFinite(n) && n >= 0 ? n.toFixed(10) : null;
  }
  return null;
}

/** Integer cents of a non-negative USD amount, rounded down ("floor") or up ("ceil"). Null when invalid. */
export function usdToCents(value: unknown, mode: "floor" | "ceil"): number | null {
  const s = decimalString(value);
  if (s === null) return null;
  const [whole, frac = ""] = s.split(".");
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  const remainder = /[1-9]/.test(frac.slice(2));
  const result = mode === "ceil" && remainder ? cents + 1 : cents;
  return Number.isSafeInteger(result) ? result : null;
}

/** Cents → USD number for display (exact for 2-decimal amounts). */
export function centsToUsd(cents: number | null): number {
  return cents === null ? 0 : cents / 100;
}
