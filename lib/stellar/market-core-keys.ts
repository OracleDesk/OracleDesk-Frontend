import { Address, type xdr } from "@stellar/stellar-sdk";

const instance = { storage: "instance", scope: "global", arity: 0 } as const;
const market = { storage: "persistent", scope: "market", arity: 1 } as const;
const collateral = { storage: "persistent", scope: "collateral", arity: 1 } as const;

export const MARKET_CORE_KEY_SPECS = {
  Admin: instance,
  PendingAdmin: instance,
  Collateral: instance,
  Treasury: instance,
  Resolver: instance,
  PendingResolver: instance,
  ResolverSnapshotFrom: instance,
  PendingMarketResolver: { ...market, storage: "instance" },
  PendingTreasury: instance,
  DefaultFeeBps: instance,
  ProtocolFeeShareBps: instance,
  DefaultBreaker: instance,
  Paused: instance,
  NextId: instance,
  DefaultRedeemHorizon: instance,
  DefaultLpExpiry: instance,
  DefaultBreakerV2: instance,
  DefaultOracleBucket: instance,
  Market: market,
  Position: { storage: "persistent", scope: "position", arity: 2 },
  Settle: market,
  Oracle: market,
  OracleV2: market,
  Obs: { ...market, arity: 2 },
  FeeTerms: market,
  SweepTerms: market,
  LpFees: market,
  Breaker: market,
  BreakerV2: market,
  MarketResolver: market,
  MarketCollateral: market,
  CollateralParams: collateral,
  Locked: collateral,
  FinalizeReceipt: market,
  Band: { ...market, storage: "temporary" },
} as const;

export function classifyMarketCoreKey(key: xdr.ScVal) {
  if (key.switch().name === "scvLedgerKeyContractInstance") {
    return { variant: "Instance", spec: instance };
  }
  if (key.switch().name !== "scvVec") return null;
  const [tag, ...parts] = key.vec() ?? [];
  if (tag?.switch().name !== "scvSymbol") return null;
  const variant = tag.sym().toString();
  if (!Object.hasOwn(MARKET_CORE_KEY_SPECS, variant)) return null;
  const spec = MARKET_CORE_KEY_SPECS[variant as keyof typeof MARKET_CORE_KEY_SPECS];
  if (parts.length !== spec.arity) return null;
  if (spec.scope === "global") return { variant, spec };
  const [first, second] = parts;
  if (spec.scope === "collateral") {
    if (first.switch().name !== "scvAddress") return null;
    return { variant, spec, collateral: Address.fromScVal(first).toString() };
  }
  if (first.switch().name !== "scvU64") return null;
  const marketId = BigInt(first.u64().toString());
  if (spec.scope === "position") {
    if (second.switch().name !== "scvAddress") return null;
    return { variant, spec, marketId, holder: Address.fromScVal(second).toString() };
  }
  if (variant === "Obs" && second.switch().name !== "scvU32") return null;
  return { variant, spec, marketId };
}
