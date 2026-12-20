import { apiClient, apiPath, type ApiRequestOptions } from "./client";
import { assertValid, parseSlugId, parseU64, parseUuid } from "@/lib/validation/ids";
import { parseFreshness, type Freshness } from "./freshness";

const marketId = (id: string) => assertValid(parseUuid(id) ?? parseSlugId(id), "market id");
const jobId = (id: string) => assertValid(parseUuid(id) ?? parseSlugId(id), "job id");

export type MarketCategory = "FED" | "ECB" | "ELECTION" | "GEOPOLITICAL" | "CRYPTO" | "MACRO" | "SPORTS" | "ENTERTAINMENT" | "POLITICS";
export type MarketStatus = "PENDING" | "ACTIVE" | "RESOLVING" | "RESOLVED" | "CANCELLED";
/** market-core takes one collateral token; EURC was dropped (docs/api.md). */
export type SettlementCurrency = "USDC";
export type ContractCategory = "Crypto" | "Macro" | "Geopolitics" | "Sports" | "Culture" | "Other";

export type ResolutionSpec =
  | { kind: "signers"; signers: string[]; threshold: number; disputeWindow: number }
  | {
      kind: "price";
      reflector: string;
      asset: { kind: "stellar"; address: string } | { kind: "other"; symbol: string };
      threshold: string;
      direction: "Above" | "AtOrAbove" | "Below" | "AtOrBelow";
      maxStaleness: number;
    };

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface Market {
  id: string;
  question: string;
  category: MarketCategory;
  contractCategory: ContractCategory;
  status: MarketStatus;
  settlementCurrency: SettlementCurrency;
  initialYesProb: number;
  currentYesProb: number | null;
  confidenceInterval: { lower: number; upper: number };
  totalLiquidity: number;
  expiryTimestamp: string;
  /** market-core u64 id as a decimal string; null until created on-chain. */
  onChainMarketId: string | null;
  creationTxHash: string | null;
  seedAmountRaw: string | null;
  questionHash: string | null;
  metaUri: string | null;
  resolutionHash: string | null;
  resolutionSpec: ResolutionSpec | null;
  /** Backend indexer stall indicator (#489). Global, not per-market. */
  indexerStale?: boolean;
  createdAt: string;
  marketUrl?: string | null;
  reasoningTraces?: MarketTracePreview[];
  _count?: {
    trades?: number;
    reasoningTraces?: number;
    positions?: number;
  };
}

export interface MarketTracePreview {
  id: string;
  agentType: "MARKET_MAKER" | "TRADER";
  edge: number;
  probabilityEstimate: number;
  verified: boolean;
  onChainTraceId?: string | null;
  createdAt: string;
}

export interface MarketDetail extends Market {
  reasoningTraces: MarketTracePreview[];
}

export interface ListMarketsParams {
  status?: MarketStatus | "";
  category?: MarketCategory | "";
  currency?: SettlementCurrency | "";
  onChain?: boolean;
  page?: number;
  limit?: number;
}

export async function listMarkets(params: ListMarketsParams = {}) {
  const { data, meta } = await apiClient.get<Market[]>("/markets", { ...params });
  return {
    markets: data,
    meta: meta as PaginationMeta | undefined,
    freshness: parseFreshness(meta) as Freshness | null,
  };
}

export async function getMarket(id: string) {
  const { data, meta } = await apiClient.get<MarketDetail>(apiPath`/markets/${marketId(id)}`);
  return Object.assign(data, { freshness: parseFreshness(meta) as Freshness | null });
}

export async function getMarketByOnChainId(onChainMarketId: string) {
  const { data, meta } = await apiClient.get<MarketDetail>(
    apiPath`/markets/on-chain/${assertValid(parseU64(onChainMarketId), "on-chain market id")}`,
  );
  return Object.assign(data, { freshness: parseFreshness(meta) as Freshness | null });
}

export interface ResolutionStatus {
  marketId: string;
  onChainMarketId: string;
  resolverState: "Unconfigured" | "SignersPending" | "Finalized";
  marketStatus: { tag: "Open" } | { tag: "Resolved"; outcome: "Yes" | "No" } | { tag: "Void" };
  resolutionHash: string | null;
  resolutionSpec: ResolutionSpec | null;
  dbStatus: MarketStatus;
}

export async function getResolution(id: string) {
  const { data } = await apiClient.get<ResolutionStatus>(apiPath`/oracle/markets/${marketId(id)}/resolution`);
  return data;
}

/**
 * Optional inputs of POST /markets/generate. The backend accepts them but the
 * market-maker agent ignores them and picks its own topic from live signals
 * (docs/api.md), so the admin console sends `{}`.
 */
export interface GenerateMarketParams {
  question?: string;
  category?: MarketCategory;
  expiry?: string;
}

export interface GenerateMarketResponse {
  jobId: string;
  message: string;
  statusUrl: string;
  hint: string;
}

/**
 * The route requires an `Idempotency-Key`: one key per logical run, reused on
 * retries, so a repeated request can never start a second paid LLM run.
 */
export async function triggerMarketGeneration(params: GenerateMarketParams, idempotencyKey: string, options?: ApiRequestOptions) {
  const { data } = await apiClient.post<GenerateMarketResponse>("/markets/generate", params, {
    "Idempotency-Key": idempotencyKey,
  }, options);

  return data;
}

/** UNKNOWN: the backend restarted after the job started (only its start log survived). */
export type GenerationJobStatus = "RUNNING" | "COMPLETED" | "FAILED" | "UNKNOWN";

/**
 * GET /markets/generation-status/:jobId. `elapsedMs` and `completedAt` are
 * absent for UNKNOWN, which carries `message` and `hint` instead. `marketUrl`
 * is an API path (/api/v1/markets/:id), not a page.
 */
export interface GenerationJob {
  jobId: string;
  status: GenerationJobStatus;
  startedAt: string;
  completedAt?: string | null;
  elapsedMs?: number;
  marketId?: string;
  /** null when the run completed without an on-chain market (dry-run or failed creation). */
  onChainMarketId?: string | null;
  question?: string;
  category?: MarketCategory;
  marketUrl?: string;
  error?: string;
  message?: string;
  hint?: string;
}

export async function getMarketGenerationStatus(id: string, options?: ApiRequestOptions) {
  const { data } = await apiClient.get<GenerationJob>(apiPath`/markets/generation-status/${jobId(id)}`, undefined, options);
  return data;
}

// ── Market provenance (#479) ──
import { z } from "zod";

const LinkStatus = z.enum(["VERIFIED", "MISMATCH", "PENDING", "UNAVAILABLE", "NOT_APPLICABLE"]);
const StrMap = z.record(z.string(), z.string());
export const ProvenanceLinkSchema = z.object({
  name: z.string().max(64),
  status: LinkStatus,
  reason: z.string().max(2000).optional(),
  expected: StrMap.optional(),
  observed: StrMap.optional(),
  evidence: StrMap.optional(),
  verifyCommand: z.string().max(4000).optional(),
});
export const MarketProvenanceSchema = z.object({
  marketId: z.string(),
  onChainMarketId: z.string().nullable(),
  asOfLedger: z.number().nullable(),
  inputsDigest: z.string(),
  links: z.array(ProvenanceLinkSchema).max(32),
  traces: z.array(z.object({
    traceId: z.string(),
    onChainTraceId: z.string().nullable(),
    links: z.array(ProvenanceLinkSchema).max(8),
  })).max(500),
  summary: z.object({ verified: z.number(), mismatched: z.number(), pending: z.number(), unavailable: z.number() }),
});

export type ProvenanceLink = z.infer<typeof ProvenanceLinkSchema>;
export type MarketProvenance = z.infer<typeof MarketProvenanceSchema>;

export async function getMarketProvenanceByOnChainId(onChainId: string, options?: ApiRequestOptions) {
  return apiClient.get(
    apiPath`/markets/on-chain/${assertValid(parseU64(onChainId), "on-chain market id")}/provenance`,
    undefined,
    { ...options, schema: MarketProvenanceSchema },
  );
}
