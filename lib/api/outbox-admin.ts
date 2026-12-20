import { z } from "zod";
import { apiClient, apiPath, ApiError, type ApiRequestOptions } from "./client";
import type { PaginationMeta } from "./markets";

export const OUTBOX_STATUSES = ["BUILT", "SIGNED", "SUBMITTED", "PENDING", "SUCCESS", "FAILED", "EXPIRED"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

const hash64 = z.string().regex(/^[0-9a-f]{64}$/i);

export const OutboxSummarySchema = z.object({
  id: z.string().uuid(),
  kind: z.string().max(64),
  refId: z.string().nullable(),
  contract: z.string().nullable(),
  method: z.string().nullable(),
  status: z.enum(OUTBOX_STATUSES),
  hash: hash64.nullable(),
  landedHash: hash64.nullable(),
  feeBumpHashes: z.array(hash64),
  bumpAttempts: z.number().int(),
  attempts: z.number().int(),
  submitLedger: z.number().int().nullable(),
  ledger: z.number().int().nullable(),
  minTime: z.string().regex(/^\d+$/).nullable(),
  maxTime: z.string().regex(/^\d+$/).nullable(),
  error: z.string().nullable(),
  handledAt: z.string().nullable(),
  createdAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
});

export type OutboxSummary = z.infer<typeof OutboxSummarySchema>;

export const DecodedEnvelopeSchema = z.object({
  source: z.string().nullable(),
  sequence: z.string().nullable(),
  fee: z.string().nullable(),
  timeBounds: z.object({ minTime: z.string().nullable(), maxTime: z.string().nullable() }).nullable(),
  operations: z.array(
    z.object({
      type: z.string(),
      contract: z.string().nullable(),
      function: z.string().nullable(),
      args: z.unknown(),
    }),
  ),
  authEntries: z.array(
    z.object({
      address: z.string(),
      nonce: z.string().nullable(),
      signatureExpirationLedger: z.number().int().nullable(),
    }),
  ),
  signatureCount: z.number().int(),
});

export type DecodedEnvelope = z.infer<typeof DecodedEnvelopeSchema>;

export const OutboxDetailSchema = OutboxSummarySchema.extend({
  args: z.unknown(),
  returnValue: z.unknown(),
  innerFee: z.string().nullable(),
  resourceFee: z.string().nullable(),
  envelope: DecodedEnvelopeSchema.nullable(),
  envelopeError: z.string().nullable(),
  feeBumps: z.array(
    z.object({
      hash: hash64,
      feeSource: z.string().nullable(),
      fee: z.string().nullable(),
      createdAt: z.string().nullable(),
    }),
  ),
  rpc: z.array(
    z.object({
      hash: hash64,
      status: z.string(),
      ledger: z.number().int().nullable(),
      createdAt: z.string().nullable(),
    }),
  ),
  expiry: z
    .object({
      decision: z.enum(["EXPIRED", "NOT_EXPIRED", "UNKNOWN"]),
      reason: z.string().nullable(),
      maxTime: z.string().nullable(),
      latestLedger: z.number().int().nullable(),
      closeTime: z.string().nullable(),
    })
    .nullable(),
  linked: z.unknown(),
});

export type OutboxDetail = z.infer<typeof OutboxDetailSchema>;

export const OutboxActionResultSchema = z.object({
  id: z.string().uuid(),
  kind: z.string(),
  fromStatus: z.enum(OUTBOX_STATUSES),
  toStatus: z.enum(OUTBOX_STATUSES),
  handled: z.boolean(),
});

export type OutboxActionResult = z.infer<typeof OutboxActionResultSchema>;

export interface OutboxFilter {
  status?: OutboxStatus[];
  kind?: string;
  refId?: string;
  hash?: string;
  unhandled?: boolean;
  page?: number;
  limit?: number;
}

function assertReason(reason: string): void {
  const trimmed = reason.trim();
  if (trimmed.length < 10 || trimmed.length > 500) {
    throw new ApiError(
      { code: "VALIDATION_ERROR", message: "Reason must be 10–500 characters after trimming.", details: {} },
      400,
    );
  }
}

export async function listOutbox(f: OutboxFilter, options: ApiRequestOptions = {}) {
  const { data, meta } = await apiClient.get<OutboxSummary[]>(
    "/admin/chain/transactions",
    {
      status: f.status?.join(","),
      kind: f.kind,
      refId: f.refId,
      hash: f.hash?.toLowerCase(),
      unhandled: f.unhandled === undefined ? undefined : String(f.unhandled),
      page: f.page,
      limit: f.limit,
    },
    { ...options, schema: z.array(OutboxSummarySchema) },
  );
  return { rows: data, meta: meta as PaginationMeta | undefined };
}

export async function getOutboxRow(id: string, options: ApiRequestOptions = {}) {
  const { data } = await apiClient.get<OutboxDetail>(
    apiPath`/admin/chain/transactions/${id}`,
    undefined,
    { ...options, schema: OutboxDetailSchema },
  );
  return data;
}

export async function recoverOutboxRow(id: string, reason: string, options: ApiRequestOptions = {}) {
  assertReason(reason);
  const { data } = await apiClient.post<OutboxActionResult>(
    apiPath`/admin/chain/transactions/${id}/recover`,
    { reason: reason.trim() },
    undefined,
    { ...options, schema: OutboxActionResultSchema },
  );
  return data;
}

export async function rerunOutboxHandler(id: string, reason: string, options: ApiRequestOptions = {}) {
  assertReason(reason);
  const { data } = await apiClient.post<OutboxActionResult>(
    apiPath`/admin/chain/transactions/${id}/rerun-handler`,
    { reason: reason.trim() },
    undefined,
    { ...options, schema: OutboxActionResultSchema },
  );
  return data;
}

export async function abandonOutboxRow(id: string, reason: string, options: ApiRequestOptions = {}) {
  assertReason(reason);
  const { data } = await apiClient.post<OutboxActionResult>(
    apiPath`/admin/chain/transactions/${id}/abandon`,
    { reason: reason.trim() },
    undefined,
    { ...options, schema: OutboxActionResultSchema },
  );
  return data;
}
