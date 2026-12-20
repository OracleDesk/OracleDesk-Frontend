import { z } from "zod";

export const INDEXER_LAG_LIMIT = 12;

export const FreshnessSchema = z.object({
  source: z.enum(["db", "indexed", "chain-cache", "rpc", "mixed"]),
  asOfLedger: z.number().int().positive().nullable(),
  ledgerClosedAt: z.string().nullable().optional(),
  indexer: z
    .object({
      lastLedger: z.number().int().nullable(),
      lagLedgers: z.number().int().nullable(),
      stale: z.boolean(),
    })
    .nullable(),
});
export type Freshness = z.infer<typeof FreshnessSchema>;

export type FreshnessState =
  | { kind: "fresh" }
  | { kind: "lagging"; lagLedgers: number | null }
  | { kind: "unknown"; reason: string };

export function parseFreshness(meta: unknown): Freshness | null {
  if (!meta || typeof meta !== "object") return null;
  const r = FreshnessSchema.safeParse((meta as { freshness?: unknown }).freshness);
  return r.success ? r.data : null;
}

export function classifyFreshness(
  f: Freshness | null,
  marketStale: boolean | undefined,
  chainLatest: number | null,
): FreshnessState {
  if (marketStale) return { kind: "lagging", lagLedgers: f?.indexer?.lagLedgers ?? null };
  if (!f) return { kind: "unknown", reason: "no freshness metadata" };
  if (!f.indexer) return { kind: "unknown", reason: "indexer probe failed" };
  if (f.indexer.stale) return { kind: "lagging", lagLedgers: f.indexer.lagLedgers };
  if (chainLatest !== null && f.asOfLedger !== null && chainLatest - f.asOfLedger > INDEXER_LAG_LIMIT)
    return { kind: "lagging", lagLedgers: chainLatest - f.asOfLedger };
  return { kind: "fresh" };
}
