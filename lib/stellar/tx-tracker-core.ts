import type { rpc } from "@stellar/stellar-sdk";
import type { ErrorContract } from "./errors";
import { sha256HexOf } from "./sha256";
import { describeFailedTransaction } from "./tx-failure";

const TRACKED_KINDS = [
  "buy", "sell", "redeem", "usdc-transfer", "lp-claim-fees", "lp-transfer",
  "pool-claim", "resolver-expire", "resolver-fallback",
] as const;

export type TrackedKind = (typeof TRACKED_KINDS)[number];

export interface TrackedTx {
  /** Lowercase 64-char hex transaction hash */
  hash: string;
  kind: TrackedKind;
  /** G-address of the account that signed */
  holder: string;
  marketId?: string;
  outcome?: "Yes" | "No";
  /** Bigint amounts represented as base-10 decimal strings */
  amounts: Record<string, string>;
  networkPassphrase: string;
  /** Epoch milliseconds at submit time */
  submittedAt: number;
  state: "pending" | "confirmed" | "failed" | "expired";
  ledger?: number;
  maxTime?: number;
  mayNotHaveBeenSent?: boolean;
  error?: { kind: string; message: string; code?: string; resultCode?: string; opResultCode?: string };
  followUp?: { type: "unlock-daily-pass"; traceId: string; amountRaw: string };
  /** In-memory only: true when persisting this record to browser storage failed. */
  unsaved?: boolean;
}

export const STORAGE_KEY = "oracledesk_pending_txs";
export const TRACKER_V2_PREFIX = "oracledesk_pending_txs:v2:";
export const TX_POLL_INTERVAL_MS = 3_000;
export const TX_POLL_LEASE_MS = 8_000;
export const TX_POLL_SETTLE_MS = 30;
const TX_POLL_LOCK_PREFIX = "oracledesk-tx-poll:";
const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export type PersistFailureReason = "quota" | "unavailable" | "serialize";

export type PersistResult =
  | { ok: true }
  | { ok: false; reason: PersistFailureReason; error?: unknown };

/**
 * Legacy v1 storage key helper.
 * @deprecated Use `trackerKey(networkPassphrase, holder)` instead. Kept only for legacy migration.
 */
export function storageKeyForHolder(holder?: string | null): string {
  return holder ? `${STORAGE_KEY}:${holder}` : STORAGE_KEY;
}

/** First 16 lowercase hex characters of the passphrase's SHA-256 digest. */
export function passphraseTag(passphrase: string): string {
  return sha256HexOf([new TextEncoder().encode(passphrase)]).slice(0, 16);
}

/** Network- and holder-scoped v2 storage key. */
export function trackerKey(networkPassphrase: string, holder: string): string {
  return `${TRACKER_V2_PREFIX}${passphraseTag(networkPassphrase)}:${holder}`;
}

/** Computes the query keys to invalidate when a trade confirms. */
export function tradeInvalidationKeys(marketId: string, holder: string) {
  return [
    ["stellar", "market", marketId] as const,
    ["stellar", "markets"] as const,
    ["stellar", "position", marketId, holder] as const,
    ["stellar", "usdcBalance", holder] as const,
    ["stellar", "equity", holder] as const,
  ];
}

/** Converts bigint values into decimal strings for serialization. */
export function toRecord(amounts: Record<string, bigint>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, val] of Object.entries(amounts)) {
    result[key] = val.toString(10);
  }
  return result;
}

/** Converts serialized decimal strings back into bigints without precision loss. */
export function fromRecord(amounts: Record<string, string>): Record<string, bigint> {
  const result: Record<string, bigint> = {};
  for (const [key, val] of Object.entries(amounts)) {
    result[key] = BigInt(val);
  }
  return result;
}

/** Validates that a parsed item matches TrackedTx shape and is within the 24h validity window. */
export function isValidRecord(item: unknown, currentNetworkPassphrase: string, now = Date.now()): item is TrackedTx {
  if (!item || typeof item !== "object") return false;
  const o = item as Partial<TrackedTx>;

  if (typeof o.hash !== "string" || !/^[a-f0-9]{64}$/i.test(o.hash)) return false;
  if (!TRACKED_KINDS.some((kind) => kind === o.kind)) return false;
  if (typeof o.holder !== "string" || o.holder.length < 50) return false;
  if (!o.amounts || typeof o.amounts !== "object") return false;
  for (const val of Object.values(o.amounts)) {
    if (typeof val !== "string" || !/^-?\d+$/.test(val)) return false;
  }
  if (o.networkPassphrase !== currentNetworkPassphrase) return false;
  if (typeof o.submittedAt !== "number" || isNaN(o.submittedAt)) return false;
  if (now - o.submittedAt > TWENTY_FOUR_HOURS_MS || o.submittedAt - now > 60_000) return false;
  if (!["pending", "confirmed", "failed", "expired"].includes(o.state as string)) return false;

  return true;
}

function safeGet(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeRemove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // ignore storage error
  }
}

function parseList(raw: string | null): unknown[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function isQuotaError(error: unknown): boolean {
  if (typeof DOMException === "undefined" || !(error instanceof DOMException)) return false;
  return error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED" || error.code === 22;
}

/**
 * One-time crash-safe migration from legacy `oracledesk_pending_txs:<holder>` into
 * per-network v2 keys. Deletes the legacy key only after every per-network write succeeds.
 */
function migrateLegacy(storage: Storage, holder: string, now: number): void {
  if (safeGet(storage, STORAGE_KEY) !== null) {
    safeRemove(storage, STORAGE_KEY);
  }

  const legacyKey = storageKeyForHolder(holder);
  const raw = safeGet(storage, legacyKey);
  if (raw === null) return;

  const byNet = new Map<string, TrackedTx[]>();
  for (const item of parseList(raw)) {
    if (!item || typeof item !== "object") continue;
    const candidate = item as Partial<TrackedTx>;
    if (typeof candidate.networkPassphrase !== "string" || !candidate.networkPassphrase) continue;
    if (!isValidRecord(item, candidate.networkPassphrase, now) || item.holder !== holder) continue;
    const list = byNet.get(item.networkPassphrase) ?? [];
    list.push(item);
    byNet.set(item.networkPassphrase, list);
  }

  for (const [net, list] of byNet) {
    const existing = parseList(safeGet(storage, trackerKey(net, holder))).filter(
      (r): r is TrackedTx => isValidRecord(r, net, now) && r.holder === holder,
    );
    const merged = mergeRecords(existing, list);
    if (!saveRecords(storage, net, merged, holder).ok) return; // keep the legacy key; retry next load
  }

  safeRemove(storage, legacyKey);
}

/** Safely reads records from storage for the given network and holder, migrating legacy v1 entries if present. */
export function loadRecords(
  storage: Storage | null,
  networkPassphrase: string,
  now = Date.now(),
  holder?: string | null,
): TrackedTx[] {
  if (!storage || !holder) return [];
  migrateLegacy(storage, holder, now);
  const raw = safeGet(storage, trackerKey(networkPassphrase, holder));
  return parseList(raw).filter(
    (item): item is TrackedTx => isValidRecord(item, networkPassphrase, now) && item.holder === holder,
  );
}

/** Strips the in-memory-only `unsaved` marker before persistence or after a successful save. */
export function stripUnsaved(record: TrackedTx): TrackedTx {
  if (!("unsaved" in record)) return record;
  const copy = { ...record };
  delete copy.unsaved;
  return copy;
}

/** Safely writes records to storage for the given network and holder, returning a typed result. */
export function saveRecords(
  storage: Storage | null,
  networkPassphrase: string,
  records: TrackedTx[],
  holder?: string | null,
): PersistResult {
  if (!storage || !holder) return { ok: false, reason: "unavailable" };
  const own = records
    .filter((r) => r.holder === holder && r.networkPassphrase === networkPassphrase)
    .map(stripUnsaved);
  let body: string;
  try {
    body = JSON.stringify(own);
  } catch (error) {
    return { ok: false, reason: "serialize", error };
  }
  try {
    storage.setItem(trackerKey(networkPassphrase, holder), body);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: isQuotaError(error) ? "quota" : "unavailable", error };
  }
}

/** Removes all persisted pending transaction records for a holder on a network. */
export function clearRecords(
  storage: Storage | null,
  networkPassphrase: string,
  holder?: string | null,
): void {
  if (!storage || !holder || !networkPassphrase) return;
  safeRemove(storage, trackerKey(networkPassphrase, holder));
}

interface TxPollLease {
  token: string;
  expiresAt: number;
}

let txPollTabId: string | undefined;
let txPollSeq = 0;
function nextPollToken(): string {
  txPollTabId ??= `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${txPollTabId}:${++txPollSeq}:${Math.random().toString(36).slice(2)}`;
}

/**
 * Coordinates single-poller ownership per transaction hash across tabs.
 * Uses `navigator.locks` (`ifAvailable: true`) when available, and a hardened
 * `localStorage` lease (unique token + settle re-read) otherwise.
 *
 * Returns `{ claimed: false }` immediately when another tab is already polling
 * `hash`, so followers rely on BroadcastChannel updates instead of hitting RPC.
 */
export async function withTxPollClaim<T>(
  hash: string,
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<{ claimed: true; value: T } | { claimed: false }> {
  if (signal.aborted) return { claimed: false };
  const normalizedHash = hash.toLowerCase();
  const lockName = `${TX_POLL_LOCK_PREFIX}${normalizedHash}`;
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks) {
    return locks.request(lockName, { mode: "exclusive", ifAvailable: true }, async (lock) => {
      if (!lock || signal.aborted) return { claimed: false as const };
      const value = await run();
      return { claimed: true as const, value };
    });
  }

  const storage =
    typeof window !== "undefined"
      ? (() => {
        try {
          return window.localStorage;
        } catch {
          return null;
        }
      })()
      : null;

  if (!storage) {
    const value = await run();
    return { claimed: true, value };
  }

  const leaseKey = `oracledesk_tx_poll_lease:${normalizedHash}`;
  const readLease = (): TxPollLease | null => {
    try {
      const raw = storage.getItem(leaseKey);
      return raw ? (JSON.parse(raw) as TxPollLease) : null;
    } catch {
      return null;
    }
  };

  const existing = readLease();
  if (existing && existing.expiresAt > Date.now()) {
    return { claimed: false };
  }

  const token = nextPollToken();
  const writeLease = () => {
    storage.setItem(leaseKey, JSON.stringify({ token, expiresAt: Date.now() + TX_POLL_LEASE_MS }));
  };
  try {
    writeLease();
  } catch {
    return { claimed: false };
  }

  await new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const t = setTimeout(resolve, TX_POLL_SETTLE_MS);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });

  const confirmed = readLease();
  if (signal.aborted || !confirmed || confirmed.token !== token || confirmed.expiresAt <= Date.now()) {
    if (confirmed?.token === token) {
      try {
        storage.removeItem(leaseKey);
      } catch {
        // ignore
      }
    }
    return { claimed: false };
  }

  const heartbeat = setInterval(() => {
    if (readLease()?.token === token) {
      try {
        writeLease();
      } catch {
        // ignore
      }
    }
  }, Math.floor(TX_POLL_LEASE_MS / 2));

  try {
    const value = await run();
    return { claimed: true, value };
  } finally {
    clearInterval(heartbeat);
    if (readLease()?.token === token) {
      try {
        storage.removeItem(leaseKey);
      } catch {
        // ignore
      }
    }
  }
}

/** Merges records from multiple writers/tabs by transaction hash. */
export function mergeRecords(existing: TrackedTx[], incoming: TrackedTx[]): TrackedTx[] {
  const map = new Map<string, TrackedTx>();

  for (const r of existing) {
    map.set(r.hash.toLowerCase(), r);
  }

  for (const r of incoming) {
    const key = r.hash.toLowerCase();
    const prev = map.get(key);
    if (!prev) {
      map.set(key, r);
    } else {
      // Final states take precedence over pending
      const isFinal = (s: TrackedTx["state"]) => s === "confirmed" || s === "failed" || s === "expired";
      const state = isFinal(r.state) ? r.state : prev.state;
      map.set(key, {
        ...prev,
        ...r,
        state,
        ledger: r.ledger ?? prev.ledger,
        error: r.error ?? prev.error,
        followUp: r.followUp ?? prev.followUp,
        mayNotHaveBeenSent: r.mayNotHaveBeenSent ?? prev.mayNotHaveBeenSent,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => b.submittedAt - a.submittedAt);
}

/** Evaluates a single transaction's updated state from an RPC getTransaction response. */
export function evaluateTxStatus(
  record: TrackedTx,
  res: rpc.Api.GetTransactionResponse,
  contract: ErrorContract = record.kind === "usdc-transfer" ? "usdc" : "marketCore",
): TrackedTx {
  if (res.status === "SUCCESS") {
    return {
      ...record,
      state: "confirmed",
      ledger: res.ledger ?? res.latestLedger,
    };
  }

  if (res.status === "FAILED") {
    const { kind, message, code, resultCode, opResultCode } = describeFailedTransaction(res, { contract });
    return {
      ...record,
      state: "failed",
      error: { kind, message, code, resultCode, opResultCode },
    };
  }

  if (res.status === "NOT_FOUND") {
    // If transaction had a time bound and latest ledger close time is past it
    if (record.maxTime && res.latestLedgerCloseTime && res.latestLedgerCloseTime > record.maxTime) {
      return {
        ...record,
        state: "expired",
        mayNotHaveBeenSent: true,
        error: {
          kind: "expired",
          message: "Transaction expired without landing on-chain (may not have been sent).",
        },
      };
    }
  }

  return record;
}
