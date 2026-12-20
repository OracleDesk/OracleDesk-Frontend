import { StrKey, scValToNative, xdr, rpc } from "@stellar/stellar-sdk";
import type { Spec } from "@stellar/stellar-sdk/contract";
import { feeTermsKey, lpFeesKey } from "./ledger-keys";
import type { LpFeesView } from "./lp";

export type LpFeesSource = "storage" | "simulation" | "legacy" | "unknown";

export interface LpFeesRead extends LpFeesView {
  source: LpFeesSource;
  ledger: number | null;
  restoreNeeded?: boolean;
}

interface ReadDeps {
  server: Pick<rpc.Server, "getLedgerEntries">;
  spec: Spec;
  simulateClaim?: () => Promise<bigint | null | { restoreNeeded: true }>;
}

function decodeFeeTerms(val: xdr.ScVal): { recipient: string; protocolShareBps: bigint } | null {
  try {
    const native = scValToNative(val) as { recipient?: string; protocol_share_bps?: number | bigint };
    const recipient = native?.recipient;
    const shareRaw = native?.protocol_share_bps;
    if (
      !recipient ||
      !(StrKey.isValidEd25519PublicKey(recipient) || StrKey.isValidContract(recipient))
    ) {
      return null;
    }
    const shareNum = typeof shareRaw === "bigint" ? Number(shareRaw) : Number(shareRaw);
    if (!Number.isInteger(shareNum) || shareNum < 0 || shareNum > 10_000) return null;
    return { recipient, protocolShareBps: BigInt(shareNum) };
  } catch {
    return null;
  }
}

function decodeI128(val: xdr.ScVal): bigint | null {
  try {
    const native = scValToNative(val);
    if (typeof native === "bigint") return native;
    if (typeof native === "number") return BigInt(native);
    if (typeof native === "string" && /^-?\d+$/.test(native)) return BigInt(native);
    return null;
  } catch {
    return null;
  }
}

function entryVal(
  entry: { val?: xdr.LedgerEntryData } | undefined,
): xdr.ScVal | null {
  if (!entry?.val) return null;
  try {
    return entry.val.contractData().val();
  } catch {
    return null;
  }
}

/** Reads FeeTerms(marketId) and LpFees(marketId) in one batched call (#491). */
export async function readLpFees(marketId: bigint, deps: ReadDeps): Promise<LpFeesRead> {
  const termsKey = feeTermsKey(deps.spec, marketId);
  const feesKey = lpFeesKey(deps.spec, marketId);
  const res = (await deps.server.getLedgerEntries(termsKey, feesKey)) as {
    entries: Array<{ key: xdr.LedgerKey; val: xdr.LedgerEntryData }>;
    latestLedger?: number;
  };
  const byKey = new Map(res.entries.map((e) => [e.key.toXDR("base64"), e]));
  const termsEntry = byKey.get(termsKey.toXDR("base64"));
  const feesEntry = byKey.get(feesKey.toXDR("base64"));
  const ledger = res.latestLedger ?? null;

  if (!termsEntry) {
    // Legacy market predates FeeTerms — all fees went to the protocol.
    return { terms: null, accrued: 0n, claimedLifetime: null, source: "legacy", ledger };
  }

  const termsVal = entryVal(termsEntry);
  const terms = termsVal ? decodeFeeTerms(termsVal) : null;
  if (!terms) {
    return { terms: null, accrued: 0n, claimedLifetime: null, source: "unknown", ledger };
  }

  if (feesEntry) {
    const feeVal = entryVal(feesEntry);
    const accrued = feeVal ? decodeI128(feeVal) : null;
    return {
      terms,
      accrued: accrued ?? 0n,
      claimedLifetime: null,
      source: accrued !== null ? "storage" : "unknown",
      ledger,
    };
  }

  // Missing LpFees usually means zero (contract removes the entry at zero).
  const simulated = await deps.simulateClaim?.().catch(() => null);
  if (simulated && typeof simulated === "object" && (simulated as { restoreNeeded?: boolean }).restoreNeeded) {
    return { terms, accrued: 0n, claimedLifetime: null, source: "simulation", ledger, restoreNeeded: true };
  }
  if (typeof simulated === "bigint") {
    return { terms, accrued: simulated, claimedLifetime: null, source: "simulation", ledger };
  }
  return { terms, accrued: 0n, claimedLifetime: null, source: "storage", ledger };
}
