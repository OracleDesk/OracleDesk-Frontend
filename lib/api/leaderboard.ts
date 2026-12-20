import { z } from "zod";
import { apiClient, apiPath, ApiError } from "./client";
import { rawAmount, signedRawAmount, stellarAddress } from "./schemas";
import type { MarketCategory, PaginationMeta } from "./markets";

/** Adapts a zod schema to the client's `ResponseSchema` structural type. */
export function zodResponse<T>(schema: z.ZodType<T>) {
  return {
    safeParse(value: unknown) {
      const parsed = schema.safeParse(value);
      if (parsed.success) return { success: true as const, data: parsed.data };
      return {
        success: false as const,
        error: {
          issues: parsed.error.issues.map((issue) => ({
            path: issue.path as readonly PropertyKey[],
            message: issue.message,
          })),
        },
      };
    },
  };
}

export const LeaderboardEntrySchema = z
  .object({
    rank: z.number().int().positive(),
    wallet: stellarAddress,
    label: z.string().max(80).nullable(),
    pnlRaw: signedRawAmount,
    volumeRaw: rawAmount,
    roiBps: z.number().int(),
    trades: z.number().int().nonnegative(),
    winRate: z.number().min(0),
    incomplete: z.boolean(),
  })
  .strict();
export type LeaderboardEntry = z.infer<typeof LeaderboardEntrySchema>;

export interface LeaderboardParams {
  window?: "7d" | "30d" | "all";
  metric?: "pnl" | "volume" | "roi";
  category?: MarketCategory | "";
  page?: number;
  limit?: number;
  includeIncomplete?: boolean;
}

export async function getLeaderboard(p: LeaderboardParams = {}) {
  const { data, meta } = await apiClient.get<LeaderboardEntry[]>(
    "/leaderboard",
    {
      window: p.window,
      metric: p.metric,
      category: p.category || undefined,
      page: p.page,
      limit: p.limit,
      includeIncomplete: p.includeIncomplete ? "true" : "false",
    },
    { schema: zodResponse(z.array(LeaderboardEntrySchema).max(100)) },
  );
  return { entries: data, meta: meta as PaginationMeta | undefined };
}

const WalletStatsSchema = z
  .object({
    wallet: stellarAddress,
    label: z.string().max(80).nullable(),
    totals: z
      .object({
        realizedPnlRaw: signedRawAmount,
        volumeRaw: rawAmount,
        feesPaidRaw: rawAmount,
        tradeCount: z.number().int().nonnegative(),
        incomplete: z.boolean(),
      })
      .strict(),
    categoryBreakdown: z
      .array(
        z
          .object({
            category: z.string().max(40),
            trades: z.number().int().nonnegative(),
            volumeRaw: rawAmount,
            realizedPnlRaw: signedRawAmount,
          })
          .strict(),
      )
      .max(50),
    positions: z
      .array(
        z
          .object({
            onChainMarketId: z.string(),
            marketQuestion: z.string().nullable().optional(),
            outcome: z.string(),
            sharesRaw: rawAmount,
            costRaw: rawAmount,
            settled: z.boolean(),
          })
          .passthrough(),
      )
      .max(100),
    recentTrades: z
      .array(
        z
          .object({
            id: z.string(),
            onChainMarketId: z.string().nullable().optional(),
            outcome: z.string().nullable().optional(),
            txHash: z.string().nullable().optional(),
            ledger: z.number().nullable().optional(),
            at: z.string().nullable().optional(),
            params: z.record(z.string(), z.unknown()).optional(),
          })
          .passthrough(),
      )
      .max(200),
  })
  .strict();
export type WalletStats = z.infer<typeof WalletStatsSchema>;

/**
 * Fetches per-wallet stats. The address is encoded via `apiPath` so a crafted
 * path segment can never reach the request unencoded.
 */
export async function getWalletStats(address: string) {
  const { data } = await apiClient.get<WalletStats>(
    apiPath`/wallets/${address}/stats`,
    undefined,
    { schema: zodResponse(WalletStatsSchema) },
  );
  return data;
}

export { ApiError };
