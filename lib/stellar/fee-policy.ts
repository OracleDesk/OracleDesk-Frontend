import { rpc } from "@stellar/stellar-sdk";
import type { AssembledTransaction } from "@stellar/stellar-sdk/contract";
import { feeBreakdown, type FeeBreakdown } from "./fees";
import { rpcPool, rpcServer } from "./clients";
import { UserFacingError } from "./errors";

export const MAX_SANE_FEE_STROOPS = 10_000_000n;

export type FeeKind =
  | "buy"
  | "sell"
  | "redeem"
  | "usdc-transfer"
  | "lp-claim"
  | "lp-transfer"
  | "pool-claim"
  | "resolver-expire"
  | "resolver-fallback"
  | "restore"
  | "extend-ttl";

export interface FeeLimits {
  softResourceFee: bigint;
  hardResourceFee: bigint;
  perEntry?: bigint;
}

export const FEE_POLICY: Record<FeeKind, FeeLimits> = {
  buy: { softResourceFee: 1_000_000n, hardResourceFee: MAX_SANE_FEE_STROOPS },
  sell: { softResourceFee: 1_000_000n, hardResourceFee: MAX_SANE_FEE_STROOPS },
  redeem: { softResourceFee: 800_000n, hardResourceFee: MAX_SANE_FEE_STROOPS },
  "usdc-transfer": { softResourceFee: 500_000n, hardResourceFee: 5_000_000n },
  "lp-claim": { softResourceFee: 1_000_000n, hardResourceFee: MAX_SANE_FEE_STROOPS },
  "lp-transfer": { softResourceFee: 1_000_000n, hardResourceFee: MAX_SANE_FEE_STROOPS },
  "pool-claim": { softResourceFee: 1_000_000n, hardResourceFee: MAX_SANE_FEE_STROOPS },
  "resolver-expire": { softResourceFee: 1_000_000n, hardResourceFee: MAX_SANE_FEE_STROOPS },
  "resolver-fallback": { softResourceFee: 1_000_000n, hardResourceFee: MAX_SANE_FEE_STROOPS },
  restore: { softResourceFee: 2_000_000n, hardResourceFee: 50_000_000n, perEntry: 1_000_000n },
  "extend-ttl": { softResourceFee: 2_000_000n, hardResourceFee: 50_000_000n, perEntry: 500_000n },
};

export type FeeVerdict = "ok" | "outlier" | "reject";
export type FeeAssessmentCode = "FeeAboveHardCap" | "FeeInconsistent" | "FeeOutlierUnconfirmed";

export interface FeeAssessment {
  verdict: FeeVerdict;
  code?: FeeAssessmentCode;
  resourceFee: bigint;
  minResourceFee: bigint;
  inclusionFee: bigint;
  softCap: bigint;
  hardCap: bigint;
  crossCheck?: { url: string; minResourceFee: bigint };
}

const CROSS_CHECK_TIMEOUT_MS = 5_000;

function sourceHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function assessFee(breakdown: FeeBreakdown, kind: FeeKind): FeeAssessment {
  const policy = FEE_POLICY[kind] ?? FEE_POLICY.buy;
  const writeEntries = BigInt(breakdown.resources.writeEntries);
  const readEntries = BigInt(breakdown.resources.readEntries);
  const extra = (policy.perEntry ?? 0n) * (kind === "extend-ttl" ? readEntries : writeEntries + readEntries);
  const softCap = (policy.softResourceFee + extra) > policy.hardResourceFee ? policy.hardResourceFee : policy.softResourceFee + extra;
  const base: FeeAssessment = {
    verdict: "ok",
    resourceFee: breakdown.resourceFee,
    minResourceFee: breakdown.minResourceFee,
    inclusionFee: breakdown.inclusionFee,
    softCap,
    hardCap: policy.hardResourceFee,
  };
  if (breakdown.resourceFee > policy.hardResourceFee) {
    return { ...base, verdict: "reject", code: "FeeAboveHardCap" };
  }
  if (breakdown.resourceFee < 0n || breakdown.minResourceFee < 0n) {
    return { ...base, verdict: "reject", code: "FeeInconsistent" };
  }
  if (breakdown.resourceFee < breakdown.minResourceFee) {
    return { ...base, verdict: "reject", code: "FeeInconsistent" };
  }
  if (breakdown.minResourceFee > 0n && breakdown.resourceFee > (breakdown.minResourceFee * 3n) / 2n) {
    return { ...base, verdict: "reject", code: "FeeInconsistent" };
  }
  if (breakdown.totalFee !== breakdown.inclusionFee + breakdown.resourceFee) {
    return { ...base, verdict: "reject", code: "FeeInconsistent" };
  }
  if (breakdown.resourceFee > softCap) return { ...base, verdict: "outlier" };
  return base;
}

export function feeAssessmentError(assessment: FeeAssessment, url?: string): UserFacingError {
  const message =
    assessment.code === "FeeAboveHardCap"
      ? "The simulated resource fee is above the allowed ceiling. The transaction was not prepared."
      : assessment.code === "FeeInconsistent"
        ? "The simulated fee does not match the transaction. The transaction was not prepared."
        : "This transaction's resource fee is unusually high. Confirm it explicitly before signing.";
  const detail = url ? ` RPC endpoint: ${sourceHost(url)}.` : "";
  return new UserFacingError({
    kind: "contract",
    code: assessment.code,
    message: `${message}${detail}`,
  });
}

export async function crossCheckFee(
  built: AssembledTransaction<unknown>["built"],
  primaryUrl: string,
  server?: rpc.Server,
): Promise<{ url: string; minResourceFee: bigint } | undefined> {
  if (!built) return undefined;
  const stats = rpcPool()?.stats() ?? [];
  const url = stats.find((s) => s.state === "healthy" && s.url !== primaryUrl)?.url;
  if (!url) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const response = await Promise.race([
      (server ?? rpcServer(url)).simulateTransaction(built),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("cross-check timeout")), CROSS_CHECK_TIMEOUT_MS);
      }),
    ]);
    if (!response || "error" in response || "restorePreamble" in response) return undefined;
    const minResourceFee = BigInt((response as { minResourceFee?: string | number }).minResourceFee ?? 0);
    return { url, minResourceFee };
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export interface FeePolicyCtx {
  confirmHighFee?: (assessment: FeeAssessment) => boolean | Promise<boolean>;
  server?: rpc.Server;
  primaryUrl?: string;
}

export interface FeePolicyTarget {
  tx: AssembledTransaction<unknown>;
  kind: FeeKind;
  feeAssessment?: FeeAssessment;
}

export async function enforceFeePolicy(prepared: FeePolicyTarget, ctx: FeePolicyCtx = {}): Promise<FeeAssessment> {
  const primaryUrl = ctx.primaryUrl ?? currentFeeUrl();
  let assessment = assessFee(feeBreakdown(prepared.tx), prepared.kind);
  if (assessment.verdict === "reject") {
    rpcPool()?.record(primaryUrl, { ms: 0, ok: false });
    throw feeAssessmentError(assessment, primaryUrl);
  }
  if (assessment.verdict === "outlier") {
    const crossCheck = await crossCheckFee(prepared.tx.built, primaryUrl, ctx.server);
    if (crossCheck) {
      assessment = { ...assessment, crossCheck };
      if (crossCheck.minResourceFee * 5n >= assessment.minResourceFee * 4n) {
        assessment = { ...assessment, verdict: "ok" };
      } else {
        rpcPool()?.record(primaryUrl, { ms: 0, ok: false });
        throw feeAssessmentError({ ...assessment, code: "FeeInconsistent" }, primaryUrl);
      }
    } else if (!(await ctx.confirmHighFee?.(assessment))) {
      throw feeAssessmentError({ ...assessment, code: "FeeOutlierUnconfirmed" }, primaryUrl);
    }
  }
  prepared.feeAssessment = assessment;
  return assessment;
}

function currentFeeUrl(): string {
  try {
    return (rpcPool()?.current() ?? "") as string;
  } catch {
    return "";
  }
}

export function assertHardCap(
  built: { fee: string | number | bigint } | null | undefined,
  hardCapStroops: bigint = MAX_SANE_FEE_STROOPS,
): void {
  if (!built) return;
  if (BigInt(built.fee) > hardCapStroops) {
    throw new UserFacingError({
      kind: "contract",
      code: "FeeAboveHardCap",
      message: "The transaction fee is above the allowed ceiling. It was not signed.",
    });
  }
}
