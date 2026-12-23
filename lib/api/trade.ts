import { apiClient, apiPath, type ApiRequestOptions } from "./client";
import { assertValid, parseTxHash, parseUuid } from "@/lib/validation/ids";
import type { z } from "zod";
import {
  COPY_TRADE_STATUSES, CopyTradeConfirmSchema, CopyTradeInitSchema, CopyTradeListSchema,
  CopyTradeQuoteSchema, CopyTradeRecordSchema,
} from "./schemas";

export type CopyTradeStatus = (typeof COPY_TRADE_STATUSES)[number];
export type CopyTradeRecord = z.infer<typeof CopyTradeRecordSchema>;
export type ConfirmOutcome =
  | { kind: "executed"; record: CopyTradeRecord }
  | { kind: "confirming"; retryAfterSeconds: number };
/** Matches the backend's 202 hint, for a row it returns as still in progress. */
export const CONFIRM_RETRY_SECONDS = 5;

/** What the wallet must sign to copy a trace: market_core.buy. */
export interface CopyTradePayload {
  contractId: string;
  onChainMarketId: string;
  outcome: "Yes" | "No";
  collateralInRaw: string;
  userWallet: string;
  userWalletMuxed?: string | null;
  traceReference: string | null;
}

export interface InitiateCopyTradeParams {
  traceId: string;
  marketId: string;
  /** 7-decimal USDC base units, as a decimal string. */
  amountRaw: string;
}

export type CopyTradeQuote = z.infer<typeof CopyTradeQuoteSchema>;

export async function getCopyTradeQuote(traceId: string, amountRaw: string, options?: ApiRequestOptions) {
  const { data } = await apiClient.get<CopyTradeQuote>(
    "/trade/copy/quote", { traceId, amountRaw }, { ...options, schema: CopyTradeQuoteSchema },
  );
  return data;
}

export async function initiateCopyTrade(params: InitiateCopyTradeParams, options?: ApiRequestOptions) {
  const idempotencyKey = options?.idempotencyKey ?? crypto.randomUUID();
  const { data } = await apiClient.post<{
    copyTradeId: string;
    transactionPayload: CopyTradePayload;
    instructions: string;
  }>("/trade/copy", params, { "Idempotency-Key": idempotencyKey }, { ...options, schema: CopyTradeInitSchema });

  return data;
}

export async function confirmCopyTrade(id: string, txHash: string, options?: ApiRequestOptions): Promise<ConfirmOutcome> {
  const copyTradeId = assertValid(parseUuid(id), "copy trade id");
  const hash = assertValid(parseTxHash(txHash), "transaction hash");
  // Deterministic idempotency key so duplicate confirms across tabs or retries are harmless.
  const idempotencyKey = `copy-confirm:${copyTradeId}:${hash.toLowerCase()}`;
  const { data } = await apiClient.patch<z.infer<typeof CopyTradeConfirmSchema>>(apiPath`/trade/copy/${copyTradeId}/confirm`, {
    txHash: hash,
  }, { "Idempotency-Key": idempotencyKey }, { ...options, schema: CopyTradeConfirmSchema });

  if ("retryAfterSeconds" in data) return { kind: "confirming", retryAfterSeconds: data.retryAfterSeconds };
  // An idempotent replay can return the row before it is executed.
  return data.status === "EXECUTED"
    ? { kind: "executed", record: data }
    : { kind: "confirming", retryAfterSeconds: CONFIRM_RETRY_SECONDS };
}

export async function getCopyTrade(id: string, options?: ApiRequestOptions) {
  const copyTradeId = assertValid(parseUuid(id), "copy trade id");
  const { data } = await apiClient.get<CopyTradeRecord>(
    apiPath`/trade/copy/${copyTradeId}`, undefined, { ...options, schema: CopyTradeRecordSchema },
  );
  return data;
}

export async function listCopyTrades(
  params: { status?: CopyTradeStatus; page: number; limit: number },
  options?: ApiRequestOptions,
) {
  const { data, meta } = await apiClient.get<CopyTradeRecord[]>(
    "/trade/copy", params, { ...options, schema: CopyTradeListSchema },
  );
  return { items: data, total: (meta as { total?: number } | undefined)?.total ?? data.length };
}
