import { Errors as MarketCoreErrors } from "@/lib/stellar/generated/market-core";
import { Errors as TreasuryErrors } from "@/lib/stellar/generated/treasury";
import { Errors as ResolverErrors } from "@/lib/stellar/generated/resolver";
import { Errors as ReasoningRegistryErrors } from "@/lib/stellar/generated/reasoning-registry";
import type { ContractName } from "@/lib/stellar/errors";
import { BACKEND_API_ERROR_CODES } from "./api-codes.generated";

export const DESCRIBED_ERROR_KINDS = [
  "stale-sequence",
  "low-reserve",
  "rejected",
  "insufficient-balance",
  "insufficient-xlm",
  "account-not-found",
  "no-trustline",
  "contract",
  "wrong-network",
  "watch-only",
  "disconnected",
  "network",
  "submission",
  "submission-exhausted",
  "expired",
  "archived",
  "bad-auth",
  "effects-mismatch",
  "unknown",
] as const;

export type DescribedErrorKind = (typeof DESCRIBED_ERROR_KINDS)[number];
export type KindCode = `kind.${DescribedErrorKind}`;
export type ContractCode = `contract.${ContractName | "usdc"}.${string}`;
export type ApiCode = `api.${ApiErrorCode}`;

export const API_ERROR_CODES = [
  ...BACKEND_API_ERROR_CODES,
  // Raised by the frontend itself.
  "BACKEND_UNREACHABLE",
  "HTTP_UNKNOWN",
] as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[number];
export type ErrorCode = KindCode | ContractCode | ApiCode | "sell.SellProceedsDropped";

export const CONTRACT_TABLES: Record<ContractName, Record<number, { message: string }>> = {
  marketCore: MarketCoreErrors,
  treasury: TreasuryErrors,
  resolver: ResolverErrors,
  reasoningRegistry: ReasoningRegistryErrors,
};

/**
 * Note: Because generated Errors values are typed as { message: string },
 * contract-code exhaustiveness is enforced by the runtime coverage test rather
 * than the TypeScript type system.
 */
export function contractCodes(): ContractCode[] {
  const codes: ContractCode[] = [];
  for (const [contract, table] of Object.entries(CONTRACT_TABLES) as [ContractName, Record<number, { message: string }>][]) {
    for (const entry of Object.values(table)) {
      codes.push(`contract.${contract}.${entry.message}`);
    }
  }
  return codes;
}

