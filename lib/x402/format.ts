import type { PaymentRequirements } from "@x402/core/types";
import { findDefaultAsset } from "@x402/stellar";
import { BUNDLE_UNIT, formatAmount } from "@/lib/stellar/units";

/**
 * Display text for an x402 amount. The asset comes from the 402 (Circle USDC
 * by default for the Stellar exact scheme), so its symbol and decimals are
 * looked up rather than assumed; unknown assets show atomic units.
 */
export function formatX402Amount(amountRaw: bigint, requirement: Pick<PaymentRequirements, "asset" | "network"> | null, fullPrecision = false): string {
  const known = requirement ? findDefaultAsset(requirement.asset, requirement.network) : { symbol: BUNDLE_UNIT.symbol, decimals: BUNDLE_UNIT.decimals };
  if (!known || !Number.isInteger(known.decimals) || known.decimals < 0 || known.decimals > 18) {
    return `${amountRaw.toString()} atomic units`;
  }
  const unit = { symbol: known.symbol, decimals: known.decimals };
  return `${formatAmount(amountRaw, unit, fullPrecision ? { minDecimals: unit.decimals } : { minDecimals: Math.min(2, unit.decimals) })} ${known.symbol}`;
}
