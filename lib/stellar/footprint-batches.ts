import type { rpc, xdr } from "@stellar/stellar-sdk";

export const MAX_FOOTPRINT_KEYS_PER_TX = 40;

export const FOOTPRINT_RESOURCE_ERROR_PATTERNS = [
  /ExceededLimit/i,
  /\bBudget\b/i,
  /resource limits?/i,
  /footprint.{0,30}(?:too large|limit)/i,
] as const;

export function classifyFootprintSimError(error: string): "resource" | "failed" {
  return FOOTPRINT_RESOURCE_ERROR_PATTERNS.some((pattern) => pattern.test(error)) ? "resource" : "failed";
}

export type FootprintSim =
  | { ok: true; sim: rpc.Api.SimulateTransactionSuccessResponse }
  | { ok: false; reason: "resource" | "failed"; error: string };

export interface FootprintBatch {
  keys: xdr.LedgerKey[];
  sim: rpc.Api.SimulateTransactionSuccessResponse;
}

export interface RejectedKey {
  key: xdr.LedgerKey;
  error: string;
}

function uniqueKeys(keys: xdr.LedgerKey[]): xdr.LedgerKey[] {
  const seen = new Set<string>();
  return keys.filter((key) => {
    const encoded = key.toXDR("base64");
    if (seen.has(encoded)) return false;
    seen.add(encoded);
    return true;
  });
}

function chunks<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) result.push(items.slice(index, index + size));
  return result;
}

export async function planFootprintBatches(
  keys: xdr.LedgerKey[],
  simulate: (batch: xdr.LedgerKey[]) => Promise<FootprintSim>,
  opts: { maxKeys?: number } = {},
): Promise<{ batches: FootprintBatch[]; rejected: RejectedKey[] }> {
  const maxKeys = opts.maxKeys ?? MAX_FOOTPRINT_KEYS_PER_TX;
  if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new RangeError("maxKeys must be a positive integer");

  const queue = chunks(uniqueKeys(keys), maxKeys);
  const batches: FootprintBatch[] = [];
  const rejected: RejectedKey[] = [];

  while (queue.length > 0) {
    const batch = queue.shift()!;
    const result = await simulate(batch);
    if (result.ok) {
      batches.push({ keys: batch, sim: result.sim });
      continue;
    }
    if (batch.length === 1) {
      rejected.push({
        key: batch[0],
        error: result.reason === "resource" ? "This entry is too large to fit in a transaction." : result.error,
      });
      continue;
    }

    const midpoint = Math.ceil(batch.length / 2);
    queue.unshift(batch.slice(midpoint));
    queue.unshift(batch.slice(0, midpoint));
  }

  return { batches, rejected };
}