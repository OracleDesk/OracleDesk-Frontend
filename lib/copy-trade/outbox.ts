import { scValToNative } from "@stellar/stellar-sdk";
import { ApiError, isAuthError } from "@/lib/api/client";
import { CONFIRM_RETRY_SECONDS, type ConfirmOutcome, type CopyTradeRecord, type CopyTradeStatus } from "@/lib/api/trade";
import { CONTRACTS } from "@/lib/stellar/config";
import { decodeInvoke, type TxCheck } from "@/lib/stellar/tx-lifecycle";

export interface SignedBuySummary {
  entrypoint: "buy" | "buy_v2";
  minSharesOutRaw: string;
  limitPriceBps?: number;
  deadline?: string;
}

export interface CopyBuyExpectation {
  trader: string; onChainMarketId: string; outcome: "Yes" | "No"; collateralInRaw: string;
  entrypoint?: "buy" | "buy_v2";
  minSharesOutRaw?: string;
  limitPriceBps?: number;
  deadline?: string;
}

const BUY_ARITY = { buy: 5, buy_v2: 7 } as const;

export function verifyCopyBuy(check: TxCheck, expect: CopyBuyExpectation): "match" | "mismatch" | "pending" | "failed" {
  if (check.kind === "not-found") return "pending";
  if (check.kind === "failed") return "failed";
  const invoke = decodeInvoke(check.envelope);
  if (!invoke || invoke.contractId !== CONTRACTS.marketCore) return "mismatch";
  if (invoke.fn !== "buy" && invoke.fn !== "buy_v2") return "mismatch";
  if (invoke.args.length !== BUY_ARITY[invoke.fn]) return "mismatch";
  if (expect.entrypoint && expect.entrypoint !== invoke.fn) return "mismatch";
  try {
    const [trader, market, outcome, amount, minOut, limit, deadline] = invoke.args.map((arg) => scValToNative(arg));
    if (trader !== expect.trader) return "mismatch";
    if (BigInt(market) !== BigInt(expect.onChainMarketId)) return "mismatch";
    if (!Array.isArray(outcome) || outcome.length !== 1 || outcome[0] !== expect.outcome) return "mismatch";
    if (BigInt(amount) !== BigInt(expect.collateralInRaw)) return "mismatch";
    if (expect.minSharesOutRaw !== undefined && BigInt(minOut) !== BigInt(expect.minSharesOutRaw)) return "mismatch";
    if (invoke.fn === "buy_v2") {
      if (expect.limitPriceBps !== undefined && Number(limit) !== expect.limitPriceBps) return "mismatch";
      if (expect.deadline !== undefined && BigInt(deadline) !== BigInt(expect.deadline)) return "mismatch";
    }
    return "match";
  } catch { return "mismatch"; }
}

export interface OutboxEntry {
  copyTradeId: string; traceId: string; marketId: string; onChainMarketId: string;
  outcome: "Yes" | "No"; collateralInRaw: string;
  state: "initiated" | "signed" | "confirming" | "confirmed" | "abandoned" | "mismatch";
  txHash: string | null; attempts: number; nextAttemptAt: number; lastError?: string; createdAt: number;
  /** Session id that paused auth. A new sign-in resumes it without a prompt loop. */
  pausedSessionId?: string | null;
  needsSession?: boolean;
  dismissed?: boolean;
  /** Translated status copy; takes the place of `lastError` when set. */
  messageKey?: CopyTradeMessageKey;
  /** Backend `failureCode` of a failed, cancelled or expired row. */
  failureCode?: string;
  /** Consecutive "still confirming" answers. */
  confirmingCount?: number;
  /** Signed buy summary recorded at sign time (verifier v2). */
  entrypoint?: "buy" | "buy_v2";
  minSharesOutRaw?: string;
  limitPriceBps?: number;
  deadline?: string;
  verifier?: number;
}
export type CopyTradeMessageKey =
  | "copyTrade.txFailed" | "copyTrade.mismatch" | "copyTrade.recorded"
  | "copyTrade.txUsed" | "copyTrade.stateChanged" | "copyTrade.invalidState";

interface Rule { state: OutboxEntry["state"]; messageKey: CopyTradeMessageKey; verify?: "server-row" }
const MISMATCH: Rule = { state: "mismatch", messageKey: "copyTrade.mismatch" };

/** What each terminal or ambiguous confirm error does to an outbox entry. */
export const COPY_CONFIRM_RULES: Readonly<Record<string, Rule>> = {
  COPY_TRADE_TX_FAILED: { state: "abandoned", messageKey: "copyTrade.txFailed" },
  COPY_TRADE_WRONG_TRADER: MISMATCH,
  COPY_TRADE_WRONG_MARKET: MISMATCH,
  COPY_TRADE_WRONG_SIDE: MISMATCH,
  COPY_TRADE_AMOUNT_EXCEEDED: MISMATCH,
  COPY_TRADE_NOT_A_BUY: MISMATCH,
  COPY_TRADE_NO_TRADE_EVENT: MISMATCH,
  COPY_TRADE_AMBIGUOUS_EVENTS: MISMATCH,
  COPY_TRADE_INVALID_EVENT: MISMATCH,
  COPY_TRADE_TX_HASH_MISMATCH: MISMATCH,
  COPY_TRADE_ALREADY_CONFIRMED: { state: "confirmed", messageKey: "copyTrade.recorded", verify: "server-row" },
  COPY_TRADE_TX_ALREADY_USED: { state: "mismatch", messageKey: "copyTrade.txUsed", verify: "server-row" },
  COPY_TRADE_STATE_CHANGED: { state: "confirming", messageKey: "copyTrade.stateChanged", verify: "server-row" },
  COPY_TRADE_INVALID_STATE: { state: "abandoned", messageKey: "copyTrade.invalidState", verify: "server-row" },
};
/** Beyond this many "still confirming" answers the normal backoff applies. */
export const MAX_CONFIRMING_REPLIES = 60;

export const RETENTION_MS = 26 * 60 * 60 * 1000;
export const MAX_OUTBOX_ENTRIES = 50;
export const retryDelay = (attempts: number) => Math.min(2 ** Math.min(attempts, 16) * 5_000, 600_000);
export const isTerminal = (entry: OutboxEntry) => ["confirmed", "abandoned", "mismatch"].includes(entry.state);

function validEntry(raw: unknown): raw is OutboxEntry {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as OutboxEntry;
  return [r.copyTradeId, r.traceId, r.marketId, r.onChainMarketId].every((v) => typeof v === "string" && v.length > 0) &&
    /^\d+$/.test(r.onChainMarketId) && typeof r.collateralInRaw === "string" && /^\d+$/.test(r.collateralInRaw) &&
    (r.outcome === "Yes" || r.outcome === "No") &&
    ["initiated", "signed", "confirming", "confirmed", "abandoned", "mismatch"].includes(r.state) &&
    (r.txHash === null || (typeof r.txHash === "string" && /^[a-f\d]{64}$/i.test(r.txHash))) &&
    Number.isFinite(r.createdAt) && Number.isFinite(r.nextAttemptAt) && Number.isInteger(r.attempts) && r.attempts >= 0 &&
    (r.entrypoint === undefined || r.entrypoint === "buy" || r.entrypoint === "buy_v2") &&
    (r.minSharesOutRaw === undefined || (typeof r.minSharesOutRaw === "string" && /^\d+$/.test(r.minSharesOutRaw))) &&
    (r.deadline === undefined || (typeof r.deadline === "string" && /^\d+$/.test(r.deadline))) &&
    (r.limitPriceBps === undefined || (Number.isInteger(r.limitPriceBps) && r.limitPriceBps >= 0 && r.limitPriceBps <= 10000));
}

/** Re-queue false mismatches from older builds (pre-buy_v2 verifier). */
const migrateStaleMismatch = (e: OutboxEntry): OutboxEntry =>
  e.state === "mismatch" && (e.verifier ?? 1) < 2 && e.txHash && !e.dismissed
    ? { ...e, state: "signed", nextAttemptAt: 0, verifier: 2, lastError: "Re-checking this trade with an updated verifier." }
    : e;
const EMPTY: readonly OutboxEntry[] = [];
const memory = new Map<string, readonly OutboxEntry[]>();
const listeners = new Set<() => void>();
const key = (address: string) => `oracledesk_copy_outbox:${address}`;
const changed = () => listeners.forEach((fn) => fn());
export const subscribeOutbox = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const emptyOutbox = () => EMPTY;

export const RECONCILE_LEASE_MS = 30_000;
export const RECONCILE_LEASE_SETTLE_MS = 30;
const RECONCILE_LOCK_PREFIX = "oracledesk-copy-reconcile:";

let reconcileTabId: string | undefined;
let reconcileSeq = 0;
function nextReconcileToken(): string {
  reconcileTabId ??= `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `${reconcileTabId}:${++reconcileSeq}:${Math.random().toString(36).slice(2)}`;
}

/** Reads directly from localStorage, bypassing the in-memory read cache. Returns null if storage is unavailable. */
export function readOutboxFromStorage(address: string): OutboxEntry[] | null {
  if (!address || typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(key(address));
    const parsed: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(validEntry)
      .slice(-MAX_OUTBOX_ENTRIES)
      .map((entry) => migrateStaleMismatch({ ...entry, txHash: entry.txHash?.toLowerCase() ?? null }));
  } catch {
    return null;
  }
}

/** Returns a stable snapshot for useSyncExternalStore; storage is always optional. */
export function readOutbox(address: string | null): readonly OutboxEntry[] {
  if (!address || typeof window === "undefined") return EMPTY;
  const cached = memory.get(address); if (cached) return cached;
  const entries = readOutboxFromStorage(address) ?? [];
  memory.set(address, entries);
  return entries;
}
export function writeOutbox(address: string, entries: readonly OutboxEntry[]): boolean {
  const next = [...entries];
  while (next.length > MAX_OUTBOX_ENTRIES) {
    const oldest = next.findIndex((entry) => isTerminal(entry) || entry.dismissed);
    if (oldest < 0) return false;
    next.splice(oldest, 1);
  }
  memory.set(address, next);
  let persisted = true;
  try { window.localStorage.setItem(key(address), JSON.stringify(next)); } catch { persisted = false; }
  changed();
  return persisted;
}

/**
 * Performs a fresh read-modify-write against localStorage so concurrent tabs
 * updating different entries never clobber each other with a stale memory cache.
 * Falls back to the in-memory snapshot only when localStorage is unavailable.
 */
export function mutateOutbox(address: string, mutator: (current: OutboxEntry[]) => OutboxEntry[]): boolean {
  const fresh = readOutboxFromStorage(address);
  const base = fresh ?? [...(memory.get(address) ?? [])];
  return writeOutbox(address, mutator(base));
}

export function appendOutboxEntry(address: string, entry: OutboxEntry): boolean {
  return mutateOutbox(address, (entries) => {
    if (entries.some((e) => e.copyTradeId === entry.copyTradeId)) return entries;
    return [...entries, { ...entry, txHash: entry.txHash?.toLowerCase() ?? null }];
  });
}

export function updateOutbox(address: string, id: string, patch: Partial<OutboxEntry>) {
  return mutateOutbox(address, (entries) => entries.map((entry) => {
    if (entry.copyTradeId !== id) return entry;
    if (isTerminal(entry) && patch.state && patch.state !== entry.state) return entry;
    // A backend confirm overwrites the hash. Once chosen, never substitute a
    // different hash for this intent, even on a manual retry.
    if (entry.txHash && patch.txHash && entry.txHash.toLowerCase() !== patch.txHash.toLowerCase()) return entry;
    return { ...entry, ...patch, txHash: (patch.txHash ?? entry.txHash)?.toLowerCase() ?? null };
  }));
}
/** Refresh local snapshots when another tab writes; same-hash confirms are idempotent. */
export function refreshOutbox(address: string) { memory.delete(address); changed(); }

interface ReconcileLease {
  token: string;
  expiresAt: number;
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Acquires a non-blocking cross-tab claim for reconciling one copy-trade entry.
 * Uses Web Locks (`ifAvailable: true`) when present, and a hardened localStorage
 * lease (unique token + settle re-read) otherwise. Returns `{ ran: false }` when
 * another tab already holds the claim.
 */
export async function withCopyTradeReconcileClaim<T>(
  address: string,
  copyTradeId: string,
  fn: () => Promise<T>,
): Promise<{ ran: true; value: T } | { ran: false }> {
  const lockName = `${RECONCILE_LOCK_PREFIX}${address}:${copyTradeId}`;
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (locks) {
    return locks.request(lockName, { mode: "exclusive", ifAvailable: true }, async (lock) => {
      if (!lock) return { ran: false as const };
      const value = await fn();
      return { ran: true as const, value };
    });
  }

  // Fallback: hardened localStorage lease with unique token + settle verification.
  const storage = typeof window !== "undefined" ? (() => { try { return window.localStorage; } catch { return null; } })() : null;
  if (!storage) {
    const value = await fn();
    return { ran: true, value };
  }

  const leaseKey = `oracledesk_copy_reconcile_lease:${address}:${copyTradeId}`;
  const readLease = (): ReconcileLease | null => {
    try {
      const raw = storage.getItem(leaseKey);
      return raw ? (JSON.parse(raw) as ReconcileLease) : null;
    } catch {
      return null;
    }
  };

  const existing = readLease();
  if (existing && existing.expiresAt > Date.now()) {
    return { ran: false };
  }

  const token = nextReconcileToken();
  const lease: ReconcileLease = { token, expiresAt: Date.now() + RECONCILE_LEASE_MS };
  try {
    storage.setItem(leaseKey, JSON.stringify(lease));
  } catch {
    return { ran: false };
  }

  await sleepMs(RECONCILE_LEASE_SETTLE_MS);
  const confirmed = readLease();
  if (!confirmed || confirmed.token !== token || confirmed.expiresAt <= Date.now()) {
    return { ran: false };
  }

  try {
    const value = await fn();
    return { ran: true, value };
  } finally {
    if (readLease()?.token === token) {
      try { storage.removeItem(leaseKey); } catch { /* ignore */ }
    }
  }
}

/**
 * Reconciles a single outbox entry under the cross-tab claim, re-reading fresh
 * state from localStorage inside the claim so a tab never duplicates a confirm
 * completed by a peer.
 */
export async function reconcileOutboxEntryCrossTab(
  address: string,
  copyTradeId: string,
  deps: ReconcileDeps,
  opts?: { forceImmediate?: boolean },
): Promise<{ claimed: boolean; entry?: OutboxEntry }> {
  const result = await withCopyTradeReconcileClaim(address, copyTradeId, async () => {
    const freshList = readOutboxFromStorage(address) ?? [...readOutbox(address)];
    const current = freshList.find((e) => e.copyTradeId === copyTradeId);
    if (!current || isTerminal(current) || current.dismissed) return current;

    const resume = current.needsSession && deps.sessionId && current.pausedSessionId !== deps.sessionId;
    const candidate = resume || opts?.forceImmediate ? { ...current, nextAttemptAt: 0 } : current;
    if (candidate.txHash && !candidate.needsSession && candidate.nextAttemptAt <= deps.now()) {
      updateOutbox(address, copyTradeId, { state: "confirming" });
    }
    const next = await reconcileEntry(candidate, address, deps);
    if (next !== candidate) {
      const latest = (readOutboxFromStorage(address) ?? [...readOutbox(address)]).find((e) => e.copyTradeId === copyTradeId);
      if (latest && !latest.dismissed && latest.txHash === current.txHash) {
        updateOutbox(address, copyTradeId, next);
      }
    }
    return next;
  });

  return result.ran ? { claimed: true, entry: result.value } : { claimed: false };
}

export interface ReconcileDeps {
  now: () => number;
  sessionId: string | null;
  check: (hash: string) => Promise<TxCheck>;
  confirm: (id: string, hash: string) => Promise<ConfirmOutcome>;
  /** The backend's own row, used to verify ambiguous answers. */
  fetchRow: (id: string) => Promise<CopyTradeRecord | null>;
  report: (error: unknown) => void;
  assertCurrent: () => void;
}

/** One deterministic step. The provider owns scheduling and persistence. */
export async function reconcileEntry(entry: OutboxEntry, trader: string, deps: ReconcileDeps): Promise<OutboxEntry> {
  if (isTerminal(entry) || entry.dismissed) return entry;
  const now = deps.now();
  if (now - entry.createdAt >= RETENTION_MS) return { ...entry, state: "abandoned", lastError: "This trade can't be verified any more: the RPC retention window has passed." };
  if (entry.state === "initiated" || !entry.txHash || entry.nextAttemptAt > now) return entry;
  if (entry.needsSession && (!deps.sessionId || entry.pausedSessionId === deps.sessionId)) return entry;
  const next: OutboxEntry = { ...entry, needsSession: false, messageKey: undefined, state: "confirming", attempts: entry.attempts + 1, nextAttemptAt: now + retryDelay(entry.attempts) };
  try {
    deps.assertCurrent();
    const checked = await deps.check(entry.txHash);
    deps.assertCurrent();
    const verdict = verifyCopyBuy(checked, { trader, ...entry });
    if (verdict === "pending") return { ...next, state: "signed", lastError: "Waiting for the transaction to appear on-chain." };
    if (verdict === "failed") return { ...next, state: "abandoned", lastError: `Transaction failed on-chain: ${checked.kind === "failed" ? checked.resultCode : "failed"}.` };
    if (verdict === "mismatch") return { ...next, state: "mismatch", lastError: "The transaction does not match this copy buy. It was not recorded." };
    if (!deps.sessionId) return { ...next, state: "signed", needsSession: true, pausedSessionId: null, lastError: "Sign in to finish recording this copy trade." };
    const outcome = await deps.confirm(entry.copyTradeId, entry.txHash);
    deps.assertCurrent();
    if (outcome.kind === "executed") return { ...next, state: "confirmed", lastError: undefined };
    return await stillConfirming(entry, next, outcome.retryAfterSeconds, deps);
  } catch (error) {
    if (isAuthError(error)) return { ...next, state: "signed", needsSession: true, pausedSessionId: deps.sessionId, lastError: "Sign in to finish recording this copy trade." };
    if (error instanceof ApiError && error.code === "COPY_TRADE_NOT_FOUND") return { ...next, state: "abandoned", lastError: "The copy-trade record no longer exists for this wallet." };
    if ((error as { code?: string })?.code === "SCOPE_CHANGED") return entry;
    const rule = error instanceof ApiError ? COPY_CONFIRM_RULES[error.code] : undefined;
    if (rule) {
      try {
        return await applyRule(rule, (error as ApiError).code, entry, next, trader, deps);
      } catch (verification) {
        // The follow-up check failed; the ordinary backoff retries the confirm.
        deps.report(verification);
      }
    }
    return { ...next, state: "signed", lastError: error instanceof Error ? error.message : "Recording failed; retrying automatically." };
  }
}

const TERMINAL_STATUSES: ReadonlySet<CopyTradeStatus> = new Set(["EXECUTED", "FAILED", "CANCELLED", "EXPIRED"]);

/** The patch a finished server row implies for a local entry. */
function terminalPatch(entry: OutboxEntry, row: CopyTradeRecord): Partial<OutboxEntry> {
  if (row.status !== "EXECUTED") {
    const messageKey = row.status === "FAILED" ? "copyTrade.txFailed" : "copyTrade.invalidState";
    return { state: "abandoned", messageKey, failureCode: row.failureCode ?? row.status, lastError: undefined };
  }
  return !entry.txHash || row.txHash?.toLowerCase() === entry.txHash
    ? { state: "confirmed", messageKey: undefined, lastError: undefined }
    : { state: "mismatch", messageKey: "copyTrade.txUsed", lastError: undefined };
}

/** An expected wait: it does not consume the backoff ladder. */
async function stillConfirming(entry: OutboxEntry, next: OutboxEntry, retryAfterSeconds: number, deps: ReconcileDeps): Promise<OutboxEntry> {
  const confirmingCount = (entry.confirmingCount ?? 0) + 1;
  // A repeated answer may be a cached replay, so ask for the row itself.
  if (confirmingCount > 1) {
    const row = await deps.fetchRow(entry.copyTradeId);
    deps.assertCurrent();
    if (row && TERMINAL_STATUSES.has(row.status)) return { ...next, ...terminalPatch(entry, row) };
  }
  const waiting: OutboxEntry = { ...next, confirmingCount, lastError: undefined };
  return confirmingCount > MAX_CONFIRMING_REPLIES
    ? waiting
    : { ...waiting, attempts: entry.attempts, nextAttemptAt: deps.now() + retryAfterSeconds * 1000 };
}

async function applyRule(rule: Rule, code: string, entry: OutboxEntry, next: OutboxEntry, trader: string, deps: ReconcileDeps): Promise<OutboxEntry> {
  const settled: OutboxEntry = { ...next, state: rule.state, messageKey: rule.messageKey, lastError: undefined };
  if (code === "COPY_TRADE_TX_FAILED") {
    // The chain outranks a backend that may be reading a lagging RPC node.
    const verdict = verifyCopyBuy(await deps.check(entry.txHash!), { trader, ...entry });
    deps.assertCurrent();
    if (verdict === "failed" || verdict === "pending") return { ...settled, failureCode: code };
    deps.report(new Error(`Backend reports ${code} for a copy trade that succeeded on-chain`));
    return { ...next, messageKey: "copyTrade.stateChanged", lastError: undefined };
  }
  if (!rule.verify) return { ...settled, failureCode: code };

  const row = await deps.fetchRow(entry.copyTradeId);
  deps.assertCurrent();
  if (row && TERMINAL_STATUSES.has(row.status)) return { ...next, ...terminalPatch(entry, row) };
  if (rule.state === "mismatch") return settled;
  return { ...next, messageKey: "copyTrade.stateChanged", lastError: undefined, nextAttemptAt: deps.now() + CONFIRM_RETRY_SECONDS * 1000 };
}

const SYNC_PAGE_SIZE = 50;
const SYNC_MAX_PAGES = 3;

export interface ServerSyncDeps {
  list: (params: { status: CopyTradeStatus; page: number; limit: number }) => Promise<{ items: CopyTradeRecord[]; total: number }>;
  /** False for a market this deployment does not list, such as one from another network. */
  isKnownMarket: (marketId: string, onChainMarketId: string) => Promise<boolean>;
  now: () => number;
}

async function fetchServerRows(deps: ServerSyncDeps): Promise<CopyTradeRecord[]> {
  const cutoff = deps.now() - RETENTION_MS;
  const rows: CopyTradeRecord[] = [];
  for (const status of ["PENDING", "CONFIRMING", "EXECUTED"] as const) {
    for (let page = 1; page <= SYNC_MAX_PAGES; page++) {
      const { items, total } = await deps.list({ status, page, limit: SYNC_PAGE_SIZE });
      const recent = status === "EXECUTED" ? items.filter((row) => Date.parse(row.createdAt) >= cutoff) : items;
      rows.push(...recent);
      // Rows arrive newest first, so one old row ends the EXECUTED scan.
      if (recent.length < items.length || page * SYNC_PAGE_SIZE >= total) break;
    }
  }
  return rows;
}

/** An outbox entry for an in-flight row this browser has no record of. */
function entryFromRow(row: CopyTradeRecord): OutboxEntry | null {
  const onChainMarketId = row.market?.onChainMarketId;
  if (!onChainMarketId || !row.amountRaw) return null;
  const txHash = row.txHash?.toLowerCase() ?? null;
  return {
    copyTradeId: row.id, traceId: row.traceId, marketId: row.marketId, onChainMarketId,
    outcome: row.direction === "YES" ? "Yes" : "No", collateralInRaw: row.amountRaw,
    // Without a hash there is nothing to verify, and nothing is ever signed from here.
    state: txHash ? "signed" : "initiated", txHash, attempts: 0, nextAttemptAt: 0,
    createdAt: Date.parse(row.createdAt), verifier: 2,
  };
}

/** Brings a local entry up to date with its row, or returns it unchanged. */
function mergeRow(entry: OutboxEntry, row: CopyTradeRecord): OutboxEntry {
  if (entry.state === "confirmed") return entry;
  if (TERMINAL_STATUSES.has(row.status)) {
    const patch = terminalPatch(entry, row);
    return isTerminal(entry) && patch.state !== "confirmed" ? entry : { ...entry, ...patch };
  }
  return !isTerminal(entry) && !entry.txHash && row.txHash
    ? { ...entry, state: "signed", txHash: row.txHash.toLowerCase(), nextAttemptAt: 0 }
    : entry;
}

/** Repairs a lost or stale outbox from the backend's history. O(local + rows). */
export async function reconcileFromServer(address: string, deps: ServerSyncDeps): Promise<{ added: number; updated: number; skipped: number }> {
  const rows = await fetchServerRows(deps);
  const local = new Set((readOutboxFromStorage(address) ?? [...readOutbox(address)]).map((e) => e.copyTradeId));

  // Market lookups happen before the write so the read-modify-write stays synchronous.
  const additions: OutboxEntry[] = [];
  const known = new Map<string, Promise<boolean>>();
  let skipped = 0;
  for (const row of rows) {
    if (local.has(row.id) || TERMINAL_STATUSES.has(row.status)) continue;
    const entry = entryFromRow(row);
    let listed = false;
    if (entry) {
      const market = `${entry.marketId}:${entry.onChainMarketId}`;
      if (!known.has(market)) known.set(market, deps.isKnownMarket(entry.marketId, entry.onChainMarketId));
      listed = await known.get(market)!;
    }
    if (entry && listed) additions.push(entry);
    else skipped++;
  }

  const byId = new Map(rows.map((row) => [row.id, row]));
  let added = 0;
  let updated = 0;
  mutateOutbox(address, (entries) => {
    const merged = entries.map((entry) => {
      const row = byId.get(entry.copyTradeId);
      const next = row ? mergeRow(entry, row) : entry;
      if (next !== entry) updated++;
      return next;
    });
    const present = new Set(merged.map((e) => e.copyTradeId));
    let open = merged.filter((e) => !isTerminal(e) && !e.dismissed).length;
    for (const entry of additions) {
      // Never push a non-terminal local entry out of a full outbox.
      if (present.has(entry.copyTradeId) || open >= MAX_OUTBOX_ENTRIES) continue;
      present.add(entry.copyTradeId);
      merged.push(entry);
      open++;
      added++;
    }
    return merged;
  });
  return { added, updated, skipped };
}
