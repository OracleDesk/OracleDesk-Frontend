import type { Market } from "./generated/market-core";

export type RedemptionPhase = "open" | "redeemable" | "closing-soon" | "finalizable" | "closed" | "unknown";

export interface RedemptionWindow {
  phase: RedemptionPhase;
  deadline: bigint | null;
  legacy: boolean;
}

export interface MarketViewLike {
  market: Market;
  lifecycle: { tag: "Open" | "Final" | "Closed" };
  redeem_deadline?: bigint | null;
}

export interface SettleStateLike {
  finalized_at: bigint;
  horizon_secs: bigint;
  closed: boolean;
}

export function windowFromView(
  view: MarketViewLike,
  ledgerNow: bigint | null,
  options: { warnSeconds?: bigint; legacy?: boolean } = {},
): RedemptionWindow {
  const deadline = view.redeem_deadline ?? null;
  if (view.lifecycle.tag === "Closed") return { phase: "closed", deadline, legacy: false };
  if (view.lifecycle.tag === "Open") return { phase: "open", deadline: null, legacy: options.legacy ?? false };
  if (deadline === null) return { phase: "redeemable", deadline: null, legacy: options.legacy ?? true };
  if (ledgerNow === null) return { phase: "unknown", deadline, legacy: false };
  if (ledgerNow >= deadline) return { phase: "finalizable", deadline, legacy: false };
  const warnSeconds = options.warnSeconds ?? 259_200n;
  return {
    phase: deadline - ledgerNow <= warnSeconds ? "closing-soon" : "redeemable",
    deadline,
    legacy: false,
  };
}

export function windowFromSettle(
  market: Market,
  settle: SettleStateLike | null,
  ledgerNow: bigint | null,
  options: { warnSeconds?: bigint } = {},
): RedemptionWindow {
  if (!settle) {
    return windowFromView(
      { market, lifecycle: { tag: market.status.tag === "Open" ? "Open" : "Final" }, redeem_deadline: null },
      ledgerNow,
      { ...options, legacy: true },
    );
  }
  const lifecycle = settle.closed ? "Closed" : market.status.tag === "Open" ? "Open" : "Final";
  const deadline = settle.finalized_at > 0n ? settle.finalized_at + settle.horizon_secs : null;
  return windowFromView({ market, lifecycle: { tag: lifecycle }, redeem_deadline: deadline }, ledgerNow, options);
}