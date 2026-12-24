import { BASE_FEE, rpc } from "@stellar/stellar-sdk";
import { currentRpcUrl, rpcServer } from "./clients";
import { loadSettings, type FeeTier } from "@/lib/settings/settings";

export type { FeeTier };
export type InclusionFeeKind = "soroban" | "classic";
export type InclusionPercentile = "p50" | "p70" | "p95";
export type InclusionFeeSource = "stats" | "cached" | "fallback";

export const MAX_INCLUSION_FEE_CAP_STROOPS = 1_000_000n;
export const MIN_LEDGERS_FOR_STATS = 10;
export const DEFAULT_INCLUSION_FEE_CAP_STROOPS = 100_000n;

const PERCENTILE: Record<FeeTier, InclusionPercentile> = {
  economy: "p50",
  standard: "p70",
  priority: "p95",
};

const CACHE_TTL_MS = 10_000;
const CACHE_REUSE_MAX_MS = 5 * 60_000;

export interface InclusionFeeChoice {
  feeStroops: bigint;
  tier: FeeTier;
  percentile: InclusionPercentile;
  capped: boolean;
  source: InclusionFeeSource;
  ledger: number | null;
}

export interface InclusionFeeOpts {
  kind?: InclusionFeeKind;
  tier?: FeeTier;
  capStroops?: bigint;
  server?: rpc.Server;
  rpcUrl?: string;
}

export interface WriteMethodOptions {
  fee: string;
  timeoutInSeconds?: number;
}

type FeeStats = rpc.Api.GetFeeStatsResponse;

function decimal(value: string | number | undefined, fallback: bigint): bigint {
  if (value === undefined || value === null || value === "") return fallback;
  try {
    return BigInt(value);
  } catch {
    return fallback;
  }
}

export function chooseInclusionFee(
  stats: FeeStats,
  opts: { kind: InclusionFeeKind; tier: FeeTier; capStroops: bigint },
): InclusionFeeChoice {
  const dist = opts.kind === "soroban" ? stats.sorobanInclusionFee : stats.inclusionFee;
  const percentile = PERCENTILE[opts.tier];
  const base = BigInt(BASE_FEE);
  const thin = Number(dist?.ledgerCount ?? 0) < MIN_LEDGERS_FOR_STATS;
  const raw = thin ? base : decimal(dist?.[percentile], base);
  const wanted = raw < base ? base : raw;
  const cap = opts.capStroops < MAX_INCLUSION_FEE_CAP_STROOPS ? opts.capStroops : MAX_INCLUSION_FEE_CAP_STROOPS;
  return {
    feeStroops: wanted > cap ? cap : wanted,
    tier: opts.tier,
    percentile,
    capped: wanted > cap,
    source: "stats",
    ledger: stats.latestLedger ?? null,
  };
}

const cache = new Map<string, { choice: InclusionFeeChoice; at: number }>();

export function __resetInclusionFeeCache(): void {
  cache.clear();
}

export async function currentInclusionFee(opts: InclusionFeeOpts = {}): Promise<InclusionFeeChoice> {
  const kind = opts.kind ?? "soroban";
  const tier = opts.tier ?? "standard";
  const capStroops = opts.capStroops ?? DEFAULT_INCLUSION_FEE_CAP_STROOPS;
  const url = opts.rpcUrl ?? currentRpcUrl();
  const key = `${url}|${kind}|${tier}|${capStroops.toString()}`;
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < CACHE_TTL_MS) return { ...hit.choice, source: "stats" };

  try {
    const stats = await (opts.server ?? rpcServer(url)).getFeeStats();
    const choice = chooseInclusionFee(stats, { kind, tier, capStroops });
    cache.set(key, { choice, at: now });
    return choice;
  } catch {
    if (hit && now - hit.at < CACHE_REUSE_MAX_MS) return { ...hit.choice, source: "cached" };
    const base = BigInt(BASE_FEE);
    const fallback = base * 10n;
    const cap = capStroops < MAX_INCLUSION_FEE_CAP_STROOPS ? capStroops : MAX_INCLUSION_FEE_CAP_STROOPS;
    return {
      feeStroops: fallback > cap ? cap : fallback,
      tier,
      percentile: PERCENTILE[tier],
      capped: fallback > cap,
      source: "fallback",
      ledger: null,
    };
  }
}

export async function writeMethodOptions(
  signerAddress: string | null | undefined,
  timeoutInSeconds: number | undefined,
  kind: InclusionFeeKind = "soroban",
  opts: Omit<InclusionFeeOpts, "tier" | "capStroops"> & { tier?: FeeTier; capStroops?: bigint } = {},
): Promise<{ options: WriteMethodOptions; choice: InclusionFeeChoice }> {
  const fees = loadSettings(signerAddress).fees;
  const choice = await currentInclusionFee({
    kind,
    tier: opts.tier ?? fees.tier,
    capStroops: opts.capStroops ?? BigInt(fees.maxInclusionFeeStroops),
    server: opts.server,
    rpcUrl: opts.rpcUrl,
  });
  return {
    options: {
      fee: choice.feeStroops.toString(),
      ...(timeoutInSeconds !== undefined ? { timeoutInSeconds } : {}),
    },
    choice,
  };
}

export async function multisigWriteMethodOptions(
  sourceAccount: string,
  timeoutInSeconds: number,
  kind: InclusionFeeKind = "soroban",
): Promise<{ options: WriteMethodOptions; choice: InclusionFeeChoice }> {
  const fees = loadSettings(sourceAccount).fees;
  const capStroops = BigInt(fees.maxInclusionFeeStroops);
  const [userChoice, priorityChoice] = await Promise.all([
    currentInclusionFee({ kind, tier: fees.tier, capStroops }),
    currentInclusionFee({ kind, tier: "priority", capStroops }),
  ]);
  const priority = priorityChoice.feeStroops > userChoice.feeStroops ? priorityChoice : userChoice;
  return {
    options: { fee: priority.feeStroops.toString(), timeoutInSeconds },
    choice: priority,
  };
}
