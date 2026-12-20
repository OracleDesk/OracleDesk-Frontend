import { apiClient, type ApiRequestOptions } from "./client";
import type { MarketCategory, SettlementCurrency } from "./markets";
import { parseFreshness, type Freshness } from "./freshness";

export interface PortfolioSummary {
  totalUsdc: number;
  deployedCapital: number;
  availableCapital: number;
  openPositions: number;
  totalPnl: number;
  dailyPnl: number;
  builderFeesEarned: number;
  correlationRisk: unknown;
  /** treasury.available_capital() read live; null if the read failed. */
  availableCapitalRaw: string | null;
  /** Exact NAV as a raw decimal string when the backend provides it. */
  navRaw?: string | null;
  treasury?: {
    availableRaw?: string | null;
    navRaw?: string | null;
  };
}

export interface PlatformStats {
  subscriberCount: number;
  totalCopyVolume: number;
  /** Exact SUM("collateralRaw") as a decimal string. Prefer over totalCopyVolume. */
  totalCopyVolumeRaw?: string;
  builderFees: number;
  marketCount: number;
  onChainMarketCount: number;
  traceCount: number;
}

export interface Position {
  id: string;
  marketId: string;
  tradeId: string | null;
  status: "OPEN" | "CLOSED" | "STOP_LOSS" | "HEDGED";
  direction: "YES" | "NO";
  /** Position size in USDC (display). The backend field is `size`. */
  size: number;
  entryPrice: number;
  currentPrice: number | null;
  pnl: number | null;
  /** Exact NUMERIC(39,0) raws from the Position row. Prefer over size/pnl floats. */
  costBasisRaw?: string | null;
  markValueRaw?: string | null;
  liquidationValueRaw?: string | null;
  unrealisedPnlRaw?: string | null;
  realisedPnlRaw?: string | null;
  feesPaidRaw?: string | null;
  createdAt: string;
  market: {
    question: string;
    category: MarketCategory;
    settlementCurrency: SettlementCurrency;
    expiryTimestamp: string;
    onChainMarketId: string | null;
  };
  trade?: {
    direction: "YES" | "NO";
    amount: number;
    edgeDetected: number;
    kellyFraction: number;
    txHash: string | null;
  } | null;
}

export interface ListPositionsParams {
  status?: Position["status"] | "";
  page?: number;
  limit?: number;
}

export async function getPortfolio(options?: ApiRequestOptions) {
  const { data, meta } = await apiClient.get<PortfolioSummary>("/portfolio", undefined, options);
  return Object.assign(data, { freshness: parseFreshness(meta) as Freshness | null });
}

export async function getPositions(params: ListPositionsParams = {}, options?: ApiRequestOptions) {
  const { data, meta } = await apiClient.get<Position[]>("/portfolio/positions", { ...params }, options);
  return { positions: data, meta, freshness: parseFreshness(meta) as Freshness | null };
}

export async function getPlatformStats() {
  const { data } = await apiClient.get<PlatformStats>("/portfolio/stats");
  return data;
}
