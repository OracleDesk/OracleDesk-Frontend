import { MuxedAccount } from "@stellar/stellar-sdk";
import type { CopyTradePayload, CopyTradeQuote } from "@/lib/api/trade";
import { validateTraceContent } from "./trace-schema";
import { fetchVerifiedTrace, type VerifiedTrace } from "./verified-trace";

export type CopyVerdictCode =
  | "COPY_CONTRACT_MISMATCH" | "COPY_MARKET_MISMATCH" | "COPY_TRACE_REFERENCE_MISMATCH"
  | "COPY_OUTCOME_MISMATCH" | "COPY_AMOUNT_MISMATCH" | "COPY_WALLET_MISMATCH"
  | "COPY_QUOTE_MISMATCH" | "COPY_TRACE_UNVERIFIED" | "COPY_TRACE_ACTION";

export interface CopyEvidence {
  trace: Pick<VerifiedTrace, "marketId" | "ipfsCid" | "action">;
  contentEdge: number | null;
  quote: CopyTradeQuote;
}

export type CopyVerdict = { ok: true } | { ok: false; code: CopyVerdictCode };

function matchesWallet(payload: CopyTradePayload, trader: string): boolean {
  if (payload.userWallet === trader) return true;
  try {
    return Boolean(payload.userWalletMuxed &&
      MuxedAccount.fromAddress(payload.userWalletMuxed, "0").baseAccount().accountId() === trader);
  } catch {
    return false;
  }
}

export function verifiedCopyEdge(trace: VerifiedTrace): number | null {
  if (trace.check.status !== "verified") return null;
  const parsed = validateTraceContent(trace.check.content);
  return parsed.ok ? parsed.data.edge ?? null : null;
}

export async function loadCopyEvidence(
  onChainTraceId: string,
  quote: CopyTradeQuote,
  signal?: AbortSignal,
  load: typeof fetchVerifiedTrace = fetchVerifiedTrace,
): Promise<CopyEvidence> {
  const trace = await load(onChainTraceId, signal);
  return { trace, contentEdge: verifiedCopyEdge(trace), quote };
}

export function verifyCopyPayload({ payload, local, evidence, marketCoreId }: {
  payload: CopyTradePayload;
  local: { trader: string; collateralIn: bigint };
  evidence: CopyEvidence;
  marketCoreId: string;
}): CopyVerdict {
  const fail = (code: CopyVerdictCode): CopyVerdict => ({ ok: false, code });
  const { trace, contentEdge, quote } = evidence;
  if (payload.contractId !== marketCoreId) return fail("COPY_CONTRACT_MISMATCH");
  if (!contentEdge || !Number.isFinite(contentEdge)) return fail("COPY_TRACE_UNVERIFIED");
  if (trace.action !== "Buy") return fail("COPY_TRACE_ACTION");
  if (trace.marketId !== payload.onChainMarketId) return fail("COPY_MARKET_MISMATCH");
  if (payload.traceReference !== null && payload.traceReference !== trace.ipfsCid) {
    return fail("COPY_TRACE_REFERENCE_MISMATCH");
  }
  if ((contentEdge > 0 ? "Yes" : "No") !== payload.outcome) return fail("COPY_OUTCOME_MISMATCH");
  if (payload.collateralInRaw !== local.collateralIn.toString()) return fail("COPY_AMOUNT_MISMATCH");
  if (!matchesWallet(payload, local.trader)) return fail("COPY_WALLET_MISMATCH");
  if (quote.onChainMarketId !== payload.onChainMarketId || quote.outcome !== payload.outcome ||
      quote.collateralInRaw !== payload.collateralInRaw) return fail("COPY_QUOTE_MISMATCH");
  return { ok: true };
}
