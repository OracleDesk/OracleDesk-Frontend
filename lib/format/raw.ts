import { floatUsdcToRaw } from "./money";

const RAW_RE = /^-?(0|[1-9]\d*)$/;

/** Parse a backend raw decimal string to bigint, or null if absent/invalid. */
export function rawOrNull(s: string | null | undefined): bigint | null {
  return typeof s === "string" && RAW_RE.test(s) ? BigInt(s) : null;
}

export interface Picked {
  raw: bigint | null;
  /** True when the value came from a float fallback rather than an exact raw field. */
  approximate: boolean;
}

let fallbackCount = 0;
const fallbackLabels = new Set<string>();

/** Dev-only diagnostic when a float fallback is used instead of a raw field. */
export function reportFloatFallback(label: string): void {
  fallbackCount += 1;
  fallbackLabels.add(label);
  if (typeof console !== "undefined" && process.env.NODE_ENV !== "production") {
    console.warn(`[money] float fallback for ${label}`);
  }
}

export function floatFallbackStats(): { count: number; labels: string[] } {
  return { count: fallbackCount, labels: [...fallbackLabels] };
}

/**
 * Prefer an exact raw decimal string; fall back to converting the backend
 * display float only when raw is absent. Records the fallback for diagnostics.
 */
export function pickRaw(
  raw: string | null | undefined,
  float: number | null | undefined,
  label: string,
): Picked {
  const exact = rawOrNull(raw);
  if (exact !== null) return { raw: exact, approximate: false };
  const approx = floatUsdcToRaw(float);
  if (approx !== null) reportFloatFallback(label);
  return { raw: approx, approximate: approx !== null };
}

/** Sum raw decimal strings with BigInt. Null if every input is absent. */
export function sumRaw(...parts: Array<string | null | undefined>): bigint | null {
  let total: bigint | null = null;
  for (const p of parts) {
    const v = rawOrNull(p);
    if (v === null) continue;
    total = total === null ? v : total + v;
  }
  return total;
}

/** Format a Picked value with an approximate marker when needed. */
export function formatPicked(p: Picked, format: (raw: bigint) => string): string {
  if (p.raw === null) return "—";
  return p.approximate ? `≈${format(p.raw)}` : format(p.raw);
}
