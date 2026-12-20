import { z } from "zod";
import { StrKey } from "@stellar/stellar-sdk";

/** Decimal-string raw amount. JSON numbers are rejected: precision may already be lost. */
export const rawAmount = z.string().regex(/^\d{1,39}$/, "expected a decimal-string raw amount");

/** Signed raw amount (NUMERIC(39,0) decimal string). Accepts a leading `-`. */
export const RawAmountSchema = z
  .string()
  .regex(/^-?(0|[1-9]\d{0,38})$/, "raw amount");

/** Decimal-string u64 id (at most 2^64 - 1). */
export const u64Id = z
  .string()
  .regex(/^\d{1,20}$/, "expected a decimal-string u64 id")
  .refine((value) => BigInt(value) < 1n << 64n, "u64 id out of range");

const strkey = z.string().regex(/^[GC][A-Z2-7]{55}$/, "expected a Stellar address");

/** G-account or C-contract StrKey. */
export const stellarAddress = z
  .string()
  .refine((v) => StrKey.isValidEd25519PublicKey(v) || StrKey.isValidContract(v), "expected a Stellar address");

export const AuthChallengeSchema = z.object({
  transaction: z.string().min(1),
  networkPassphrase: z.string().min(1),
  expiresAt: z.string(),
});

export const CopyTradePayloadSchema = z.object({
  contractId: strkey,
  onChainMarketId: u64Id,
  outcome: z.enum(["Yes", "No"]),
  collateralInRaw: rawAmount,
  userWallet: strkey,
  userWalletMuxed: z.string().nullable().optional(),
  traceReference: z.string().nullable().default(null),
});

export const CopyTradeInitSchema = z.object({
  copyTradeId: z.string().min(1),
  transactionPayload: CopyTradePayloadSchema,
  instructions: z.string(),
  expiresAt: z.string().optional(),
});

export const COPY_TRADE_STATUSES = ["PENDING", "CONFIRMING", "EXECUTED", "FAILED", "CANCELLED", "EXPIRED"] as const;

/** A copy-trade row. The confirm response is the bare row, so `market` may be absent. */
export const CopyTradeRecordSchema = z.object({
  id: z.string().uuid(),
  traceId: z.string(),
  marketId: z.string(),
  direction: z.enum(["YES", "NO"]),
  amountRaw: rawAmount.nullable(),
  status: z.enum(COPY_TRADE_STATUSES),
  txHash: z.string().regex(/^[a-f\d]{64}$/i).nullable(),
  ledger: z.number().int().nullable(),
  failureCode: z.string().nullable(),
  expiresAt: z.string().nullable(),
  confirmedAt: z.string().nullable(),
  createdAt: z.string(),
  market: z.object({ id: z.string(), onChainMarketId: u64Id.nullable() }).partial().nullish(),
});

export const CopyTradeListSchema = z.array(CopyTradeRecordSchema);

/** 200 returns the row; 202 returns only the pending notice. */
export const CopyTradeConfirmSchema = z.union([
  CopyTradeRecordSchema,
  z.object({ status: z.literal("CONFIRMING"), retryAfterSeconds: z.number().int().min(1).max(300) }),
]);

export const CopyTradeQuoteSchema = z.object({
  traceId: z.string(),
  marketId: z.string(),
  onChainMarketId: u64Id,
  outcome: z.enum(["Yes", "No"]),
  collateralInRaw: rawAmount,
  impact: z.unknown(),
});

export const GuardianTxSchema = z.object({
  xdr: z.string().min(1),
  networkPassphrase: z.string().min(1),
  validUntil: z.string(),
  guardian: strkey,
  kind: z.enum(["cancel_proposal", "guardian_void_market"]),
  onChainMarketId: u64Id,
});

export const DisputeReviewSchema = z.object({
  id: z.string().min(1),
  onChainMarketId: u64Id,
  proposedOutcome: z.string().nullable(),
  verdict: z.enum(["PENDING", "AGREE", "DISAGREE", "INSUFFICIENT", "ERROR"]),
  independentOutcome: z.string().nullable().optional(),
  confidence: z.number().nullable().optional(),
  evidenceHash: z.string().nullable().optional(),
  windowEndsAt: z.union([z.string(), z.number()]).nullable().optional(),
  windowRemainingSecs: z.number().nullable().optional(),
  acknowledgedBy: z.string().nullable().optional(),
  acknowledgedAt: z.string().nullable().optional(),
  resolvedAs: z.enum(["FINALIZED", "CANCELLED"]).nullable().optional(),
});

export type GuardianTx = z.infer<typeof GuardianTxSchema>;
export type DisputeReview = z.infer<typeof DisputeReviewSchema>;
