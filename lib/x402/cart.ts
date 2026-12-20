import type { PaymentRequired, PaymentRequirements } from "@x402/core/types";
import type { TraceCheck } from "@/lib/stellar/trace";
import {
  amountOf,
  selectRequirement,
  type PolicyDecision,
  type PolicyEvaluator,
  type RequirementsResult,
  type UnlockResult,
} from "./client";
import {
  JournalUnavailableError,
  REDELIVERABLE_STATES,
  type JournalEntry,
  type PaymentJournal,
  type X402Network,
} from "./recovery";

/**
 * Unlock cart: pick several locked traces, quote each from its live 402, and
 * pay them one after another. x402 has no multi-resource payment, so each
 * item is its own 402 → sign → retry round trip (and its own wallet prompt);
 * the cart makes the batch predictable: re-quote before each signature, pause
 * on price increases, stop on policy limits, and end with one receipt.
 * All amounts are bigint atomic units.
 */

export type CartStatus = "queued" | "quoting" | "ready" | "paying" | "verifying" | "unlocked" | "skipped" | "failed";
export type PaymentState = "none" | "reserved" | "settled";

export interface CartQuote {
  /** Null when the trace was already free for this wallet (200 without payment). */
  paymentRequired: PaymentRequired | null;
  requirement: PaymentRequirements | null;
  amountRaw: bigint;
  quotedAt: number;
}

export interface CartItem {
  onChainTraceId: string;
  backendTraceId: string;
  marketQuestion: string;
  /** Backend's unlockPriceRaw: a display hint before quoting, never the charged amount. */
  hintPriceRaw?: bigint;
  quote?: CartQuote;
  status: CartStatus;
  reason?: string;
  txHash?: string;
  verification?: TraceCheck["status"];
  paidRaw?: bigint;
  /** Settled on-chain (or treated as settled) for this run's budget. */
  committedRaw?: bigint;
  /** Signed and possibly settling; still counts against the run's spend. */
  reservedRaw?: bigint;
  paymentState?: PaymentState;
  /** Paid (or possibly paid) without a verified unlock: show in the receipt for support. */
  needsSupport?: boolean;
}

export interface CartTrace {
  id: string;
  onChainTraceId?: string | null;
  unlockPriceRaw?: string;
  market?: { question: string } | null;
}

export const NOT_ON_CHAIN = "Not published on-chain yet";
export const QUOTE_CONCURRENCY = 3;

const parseRaw = (value: string | undefined) => (value && /^\d+$/.test(value) ? BigInt(value) : undefined);

/** Adds a trace, deduplicated by on-chain id. Traces not on-chain can't be bought through x402. O(n). */
export function addToCart(items: readonly CartItem[], trace: CartTrace): { items: CartItem[]; error?: string } {
  if (!trace.onChainTraceId) return { items: [...items], error: NOT_ON_CHAIN };
  if (items.some((item) => item.onChainTraceId === trace.onChainTraceId)) return { items: [...items] };
  return {
    items: [
      ...items,
      {
        onChainTraceId: trace.onChainTraceId,
        backendTraceId: trace.id,
        marketQuestion: trace.market?.question ?? "Reasoning trace",
        hintPriceRaw: parseRaw(trace.unlockPriceRaw),
        status: "queued",
      },
    ],
  };
}

export const removeFromCart = (items: readonly CartItem[], onChainTraceId: string) =>
  items.filter((item) => item.onChainTraceId !== onChainTraceId);

/** Runs `fn` over `items` with at most `limit` in flight, keeping order. */
async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Quotes every item from its live 402, three at a time. */
export async function quoteCart(
  items: readonly CartItem[],
  deps: { requestRequirements: (onChainTraceId: string) => Promise<RequirementsResult>; network: X402Network; now?: () => number },
  onUpdate: (item: CartItem) => void,
  signal?: AbortSignal,
): Promise<CartItem[]> {
  const now = deps.now ?? Date.now;
  return mapWithConcurrency(items, QUOTE_CONCURRENCY, async (item) => {
    if (signal?.aborted) return item;
    onUpdate({ ...item, status: "quoting" });
    let quoted: CartItem;
    try {
      const result = await deps.requestRequirements(item.onChainTraceId);
      if (result.status === "free") {
        quoted = { ...item, status: "ready", reason: undefined, quote: { paymentRequired: null, requirement: null, amountRaw: 0n, quotedAt: now() } };
      } else {
        const requirement = selectRequirement(result.paymentRequired, deps.network);
        quoted = {
          ...item,
          status: "ready",
          reason: undefined,
          quote: { paymentRequired: result.paymentRequired, requirement, amountRaw: amountOf(requirement), quotedAt: now() },
        };
      }
    } catch (error) {
      quoted = { ...item, status: "failed", reason: error instanceof Error ? error.message : "Couldn't get a price" };
    }
    onUpdate(quoted);
    return quoted;
  });
}

export interface CheckoutPlan {
  totalRaw: bigint;
  /** Quoted items that fit the remaining daily allowance, in cart order. */
  affordable: CartItem[];
  overLimit: CartItem[];
  /** True when the daily pass costs no more than these unlocks. */
  recommendDailyPass: boolean;
}

/** Totals the quoted items and splits them by the remaining daily allowance. O(n). */
export function planCheckout(
  items: readonly CartItem[],
  ctx: { remainingTodayRaw: bigint | null; dailyPassPriceRaw: bigint | null },
): CheckoutPlan {
  let totalRaw = 0n;
  let running = 0n;
  const affordable: CartItem[] = [];
  const overLimit: CartItem[] = [];
  for (const item of items) {
    if (item.status !== "ready" || !item.quote) continue;
    totalRaw += item.quote.amountRaw;
    running += item.quote.amountRaw;
    if (ctx.remainingTodayRaw === null || running <= ctx.remainingTodayRaw) affordable.push(item);
    else overLimit.push(item);
  }
  const recommendDailyPass = ctx.dailyPassPriceRaw !== null && totalRaw > 0n && totalRaw >= ctx.dailyPassPriceRaw;
  return { totalRaw, affordable, overLimit, recommendDailyPass };
}

export type PriceChangeChoice = "accept" | "accept-all" | "skip";

export interface CheckoutDeps {
  wallet: string;
  network: X402Network;
  /** The journaled unlock (unlockTrace with payAgainIfExpired). */
  unlock: (item: CartItem, evaluate: PolicyEvaluator) => Promise<UnlockResult>;
  /** The spending policy; without one, the conservative fallback applies. */
  policy?: (requirement: PaymentRequirements, ctx: { spentRaw: bigint }) => PolicyDecision | Promise<PolicyDecision>;
  /** The total the user confirmed before starting. */
  confirmedTotalRaw: bigint;
  /** Pauses the run on a price increase until the user chooses. */
  decidePriceChange: (item: CartItem, quotedRaw: bigint, newRaw: bigint) => Promise<PriceChangeChoice>;
  /** Journal used to derive committed/reserved amounts after a throw. */
  journal: Pick<PaymentJournal, "findOpen">;
  now?: () => number;
}

export interface ReceiptLine {
  onChainTraceId: string;
  backendTraceId: string;
  marketQuestion: string;
  status: CartStatus;
  quotedRaw: bigint | null;
  paidRaw: bigint;
  committedRaw?: bigint;
  reservedRaw?: bigint;
  paymentState?: PaymentState;
  txHash?: string;
  verification?: TraceCheck["status"];
  reason?: string;
  needsSupport: boolean;
}

export interface CheckoutReceipt {
  wallet: string;
  network: X402Network;
  startedAt: string;
  finishedAt: string;
  totalPaidRaw: bigint;
  totalReservedRaw: bigint;
  lines: ReceiptLine[];
  needsSupport: boolean;
}

/** Policy denials that end the run: later items would hit the same limit. */
const RUN_ENDING_DENIALS = new Set(["over-daily", "over-per-trace", "over-confirmed-total"]);

/**
 * Derives this run's committed (settled) and reserved (signed, may still settle)
 * amounts from the unlock result or, on a throw, from the journal entry.
 */
export function committedFor(
  item: CartItem,
  outcome: { result: UnlockResult } | { error: unknown; entry: JournalEntry | undefined | "unreadable" },
  runStartedAt: number,
): Pick<CartItem, "committedRaw" | "reservedRaw" | "paymentState" | "paidRaw"> {
  if ("result" in outcome) {
    const r = outcome.result;
    switch (r.status) {
      case "unlocked": {
        // A redelivery of a payment made before this run does not consume this run's budget.
        if (r.entry && r.entry.createdAt < runStartedAt) return { committedRaw: 0n, reservedRaw: 0n, paymentState: "settled", paidRaw: 0n };
        return { committedRaw: r.paidRaw, reservedRaw: 0n, paymentState: r.paidRaw > 0n ? "settled" : "none", paidRaw: r.paidRaw };
      }
      case "settled-undelivered": {
        const amt = BigInt(r.entry.amountRaw);
        return { committedRaw: amt, reservedRaw: 0n, paymentState: "settled", paidRaw: amt };
      }
      case "retryable":
        return { committedRaw: 0n, reservedRaw: BigInt(r.entry.amountRaw), paymentState: "reserved", paidRaw: 0n };
      default:
        return { committedRaw: 0n, reservedRaw: 0n, paymentState: "none", paidRaw: 0n };
    }
  }
  const e = outcome.entry;
  if (e === "unreadable") return { committedRaw: 0n, reservedRaw: item.quote?.amountRaw ?? 0n, paymentState: "reserved", paidRaw: 0n };
  if (!e || e.createdAt < runStartedAt) return { committedRaw: 0n, reservedRaw: 0n, paymentState: "none", paidRaw: 0n };
  if (e.state === "delivered" || e.state === "settled-undelivered")
    return { committedRaw: BigInt(e.amountRaw), reservedRaw: 0n, paymentState: "settled", paidRaw: BigInt(e.amountRaw) };
  if (REDELIVERABLE_STATES.includes(e.state))
    return { committedRaw: 0n, reservedRaw: BigInt(e.amountRaw), paymentState: "reserved", paidRaw: 0n };
  return { committedRaw: 0n, reservedRaw: 0n, paymentState: "none", paidRaw: 0n };
}

function settledItem(item: CartItem, result: UnlockResult): CartItem {
  switch (result.status) {
    case "unlocked": {
      const paid = result.paidRaw > 0n;
      const base = { ...item, paidRaw: result.paidRaw, txHash: result.settlementTxHash, verification: result.check.status };
      if (result.check.status === "verified") return { ...base, status: "unlocked", reason: undefined };
      const reason = result.check.status === "mismatch" ? "hash-mismatch" : "verification-unavailable";
      return { ...base, status: "failed", reason, needsSupport: paid };
    }
    case "settled-undelivered":
      return {
        ...item,
        status: "failed",
        reason: result.reason,
        paidRaw: BigInt(result.entry.amountRaw),
        txHash: result.entry.settlementTxHash,
        verification: result.reason === "hash-mismatch" ? "mismatch" : undefined,
        needsSupport: true,
      };
    case "retryable":
      // Signed and saved; it may still settle. Reopening the trace redelivers it.
      return { ...item, status: "failed", reason: result.error, paidRaw: 0n, needsSupport: true };
    case "expired":
      return { ...item, status: "failed", reason: "previous-payment-expired", paidRaw: 0n };
    case "denied":
      return { ...item, status: result.reason === "terms-changed" ? "failed" : "skipped", reason: result.reason, paidRaw: 0n };
  }
}

/**
 * Pays the items one by one (each waits for its wallet prompt to resolve).
 * Before every signature the item is re-quoted by the unlock's own 402:
 *   - a different payTo, asset or network is never accepted;
 *   - a higher price pauses the run for the user's choice;
 *   - a lower price proceeds and the receipt keeps both amounts;
 *   - then the spending policy (or the conservative fallback) runs.
 * Aborting stops before the next item; remaining items are skipped.
 */
export async function runCheckout(
  items: readonly CartItem[],
  deps: CheckoutDeps,
  onUpdate: (item: CartItem) => void,
  signal: AbortSignal,
): Promise<CheckoutReceipt> {
  const now = deps.now ?? Date.now;
  const runStartedAt = now();
  const startedAt = new Date(runStartedAt).toISOString();
  const done: CartItem[] = [];
  let committedRaw = 0n;
  let reservedRaw = 0n;
  const spentRaw = () => committedRaw + reservedRaw;
  let acceptAllIncreases = false;
  let approvedExtraRaw = 0n;
  let stopReason: string | null = null;

  for (const item of items) {
    if (stopReason === null && signal.aborted) stopReason = typeof signal.reason === "string" ? signal.reason : "cancelled";
    if (item.status !== "ready" || !item.quote) {
      done.push(item);
      continue;
    }
    if (stopReason !== null) {
      const skipped = { ...item, status: "skipped" as const, reason: stopReason, paidRaw: 0n };
      onUpdate(skipped);
      done.push(skipped);
      continue;
    }

    const quote = item.quote;
    let current: CartItem = { ...item, status: "paying" };
    onUpdate(current);

    const evaluate: PolicyEvaluator = async (requirement) => {
      const quoted = quote.requirement;
      if (quoted && (requirement.payTo !== quoted.payTo || requirement.asset !== quoted.asset || requirement.network !== quoted.network)) {
        return { allow: false, reason: "terms-changed", message: "The payee or asset changed since the quote." };
      }
      const amount = amountOf(requirement);
      const extra = amount > quote.amountRaw ? amount - quote.amountRaw : 0n;
      if (amount > quote.amountRaw && !acceptAllIncreases) {
        current = { ...current, status: "failed", reason: "price-increased" };
        onUpdate(current);
        const choice = await deps.decidePriceChange(current, quote.amountRaw, amount);
        if (choice === "skip") return { allow: false, reason: "price-increased", message: "Skipped after a price increase." };
        if (choice === "accept-all") acceptAllIncreases = true;
        current = { ...current, status: "paying", reason: undefined };
        onUpdate(current);
      }
      // Confirmed-total cap is enforced before any policy. `extra` is on both
      // sides so an accepted increase is not double-counted; it is only added
      // to `approvedExtraRaw` when the item is actually allowed.
      if (spentRaw() + amount > deps.confirmedTotalRaw + approvedExtraRaw + extra) {
        return { allow: false, reason: "over-confirmed-total" };
      }
      const decision = deps.policy ? await deps.policy(requirement, { spentRaw: spentRaw() }) : { allow: true as const };
      if (decision.allow) approvedExtraRaw += extra;
      return decision;
    };

    let next: CartItem;
    let amounts: Pick<CartItem, "committedRaw" | "reservedRaw" | "paymentState" | "paidRaw">;
    try {
      const result = await deps.unlock(current, evaluate);
      next = settledItem(current, result);
      amounts = committedFor(current, { result }, runStartedAt);
    } catch (error) {
      let entry: JournalEntry | undefined | "unreadable";
      try {
        entry = await deps.journal.findOpen(deps.wallet, deps.network, current.onChainTraceId);
      } catch {
        entry = "unreadable";
      }
      if (error instanceof JournalUnavailableError || entry === "unreadable") stopReason = "storage-unavailable";
      amounts = committedFor(current, { error, entry }, runStartedAt);
      next = {
        ...current,
        status: "failed",
        reason: error instanceof Error ? error.message : "Unlock failed",
        ...amounts,
      };
    }
    committedRaw += amounts.committedRaw ?? 0n;
    reservedRaw += amounts.reservedRaw ?? 0n;
    next = { ...next, ...amounts };
    if (next.status === "skipped" && next.reason && RUN_ENDING_DENIALS.has(next.reason)) stopReason = next.reason;
    onUpdate(next);
    done.push(next);
  }

  const lines: ReceiptLine[] = done.map((item) => ({
    onChainTraceId: item.onChainTraceId,
    backendTraceId: item.backendTraceId,
    marketQuestion: item.marketQuestion,
    status: item.status,
    quotedRaw: item.quote?.amountRaw ?? null,
    paidRaw: item.paidRaw ?? 0n,
    committedRaw: item.committedRaw,
    reservedRaw: item.reservedRaw,
    paymentState: item.paymentState,
    txHash: item.txHash,
    verification: item.verification,
    reason: item.reason,
    needsSupport: Boolean(item.needsSupport),
  }));
  return {
    wallet: deps.wallet,
    network: deps.network,
    startedAt,
    finishedAt: new Date(now()).toISOString(),
    totalPaidRaw: lines.reduce((sum, line) => sum + (line.committedRaw ?? line.paidRaw), 0n),
    totalReservedRaw: lines.reduce((sum, line) => sum + (line.reservedRaw ?? 0n), 0n),
    lines,
    needsSupport: lines.some((line) => line.needsSupport),
  };
}

/** Receipt as JSON with amounts as decimal strings of atomic units. */
export const receiptToJson = (receipt: CheckoutReceipt) =>
  JSON.stringify(receipt, (_key, value) => (typeof value === "bigint" ? value.toString() : value), 2);

// ─── Session persistence (ids only; quotes are always re-fetched) ───────────

interface StoredCartItem {
  onChainTraceId: string;
  backendTraceId: string;
  marketQuestion: string;
  hintPriceRaw?: string;
}

export const cartKey = (wallet: string, network: X402Network) => `oracledesk_x402_cart:${network}:${wallet}`;

export function saveCart(storage: Storage | null, key: string, items: readonly CartItem[]): void {
  const stored: StoredCartItem[] = items.map(({ onChainTraceId, backendTraceId, marketQuestion, hintPriceRaw }) => ({
    onChainTraceId,
    backendTraceId,
    marketQuestion,
    hintPriceRaw: hintPriceRaw?.toString(),
  }));
  try {
    storage?.setItem(key, JSON.stringify(stored));
  } catch {
    // Blocked storage: the cart lives for this page only.
  }
}

/** Restores the cart as queued items; a stale quote is never reused. */
export function loadCart(storage: Storage | null, key: string): CartItem[] {
  try {
    const parsed: unknown = JSON.parse(storage?.getItem(key) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((raw: Partial<StoredCartItem>) =>
      typeof raw?.onChainTraceId === "string" && typeof raw.backendTraceId === "string"
        ? [
            {
              onChainTraceId: raw.onChainTraceId,
              backendTraceId: raw.backendTraceId,
              marketQuestion: typeof raw.marketQuestion === "string" ? raw.marketQuestion : "Reasoning trace",
              hintPriceRaw: parseRaw(raw.hintPriceRaw),
              status: "queued" as const,
            },
          ]
        : [],
    );
  } catch {
    return [];
  }
}
