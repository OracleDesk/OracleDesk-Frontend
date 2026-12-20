import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { Market, PaginationMeta } from "@/lib/api/markets";
import { listMarkets } from "@/lib/api/markets";

type ListPage = { markets: Market[]; meta?: PaginationMeta; freshness?: unknown };

export interface ListPriceUpdate {
  onChainMarketId: string;
  priceYesBps: number;
  ledger: number;
}

const lastPatchedLedger = new Map<string, number>();

/**
 * Rewrites `currentYesProb` for matching rows in every cached market list
 * (plain and infinite) without a network request. Out-of-order ticks are
 * ignored. Returning the same page object when nothing changed keeps
 * structural sharing intact.
 */
export function patchMarketListPrices(qc: QueryClient, u: ListPriceUpdate): number {
  if ((lastPatchedLedger.get(u.onChainMarketId) ?? 0) > u.ledger) return 0;
  lastPatchedLedger.set(u.onChainMarketId, u.ledger);
  const prob = u.priceYesBps / 10_000;
  const patchPage = (p: ListPage): ListPage => {
    let changed = false;
    const markets = p.markets.map((m) => {
      if (m.onChainMarketId !== u.onChainMarketId || m.currentYesProb === prob) return m;
      changed = true;
      return { ...m, currentYesProb: prob };
    });
    return changed ? { ...p, markets } : p;
  };
  let touched = 0;
  qc.setQueriesData<ListPage | InfiniteData<ListPage, number>>({ queryKey: ["markets"] }, (old) => {
    if (!old) return old;
    touched++;
    return "pages" in old ? { ...old, pages: old.pages.map(patchPage) } : patchPage(old);
  });
  return touched;
}

/**
 * Refetches only page 1 of each infinite market list and merges it,
 * deduplicating ids that moved between pages. Plain single-page lists are
 * invalidated normally. Errors fall back to a non-refetching invalidation.
 */
export async function refreshMarketListHead(qc: QueryClient): Promise<void> {
  const lists = qc.getQueryCache().findAll({ queryKey: ["markets", "infinite"] });
  await Promise.all(
    lists.map(async (q) => {
      const params = (q.queryKey[2] ?? {}) as Omit<import("@/lib/api/markets").ListMarketsParams, "page">;
      try {
        const head = await listMarkets({ ...params, page: 1, limit: params.limit ?? 50 });
        qc.setQueryData<InfiniteData<ListPage, number>>(q.queryKey, (old) => {
          if (!old) return old;
          const headIds = new Set(head.markets.map((m) => m.id));
          const rest = old.pages.slice(1).map((p) => ({
            ...p,
            markets: p.markets.filter((m) => !headIds.has(m.id)),
          }));
          return {
            ...old,
            pages: [head as ListPage, ...rest],
          };
        });
      } catch {
        qc.invalidateQueries({ queryKey: q.queryKey, refetchType: "none" });
      }
    }),
  );
  await qc.invalidateQueries({
    queryKey: ["markets"],
    predicate: (q) => q.queryKey[1] !== "infinite",
  });
}

/** 300s when the socket is connected and at least one visible market has a healthy stream; 60s otherwise. */
export function marketListRefetchInterval(status: string, anyHealthy: boolean): number {
  return status === "connected" && anyHealthy ? 300_000 : 60_000;
}
