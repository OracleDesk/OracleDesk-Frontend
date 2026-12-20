/**
 * Private realtime event hint router (Issue #242).
 *
 * Security invariants:
 *  - Private events carry no user or wallet id: they are attributed strictly by
 *    the authenticated connection's captured UserScope ticket, verified at BOTH
 *    receive time and application time (`ticket.assertCurrent()`).
 *  - `PAYMENT_CONFIRMED` and `COPY_TRADE_CONFIRMED` are treated strictly as HINTS:
 *    they trigger an immediate run of `verifyPendingPayment` or the single-claim
 *    copy-trade reconciler (`reconcileOutboxEntryCrossTab`), never marking
 *    anything confirmed locally on their own and never skipping verification.
 *  - Events for unknown local ids/hashes are ignored.
 *  - `POSITION_EXITED` (#475) is a hint too: it is resolved from backend ids to
 *    on-chain ids and checked against the anchored exit trace in
 *    reasoning-registry before anything reaches listeners.
 */

import { NETWORK_PASSPHRASE } from "@/lib/stellar/config";
import { checkTransaction } from "@/lib/stellar/tx-lifecycle";
import { confirmCopyTrade, getCopyTrade } from "@/lib/api/trade";
import { reportError } from "@/lib/observability/report";
import { listPending } from "@/lib/payments/pending";
import { verifyPendingPayment, type VerifyResult } from "@/lib/payments/verify";
import {
  isTerminal,
  readOutbox,
  readOutboxFromStorage,
  reconcileOutboxEntryCrossTab,
  type ReconcileDeps,
} from "@/lib/copy-trade/outbox";
import type { UserScope } from "@/lib/query/scope";
import { getTrace as getBackendTrace, type ReasoningTrace } from "@/lib/api/traces";
import { getMarket as getBackendMarket, type Market } from "@/lib/api/markets";
import { fetchVerifiedTrace, type VerifiedTrace } from "@/lib/stellar/verified-trace";
import {
  isMarketId,
  type CopyTradeConfirmedEvent,
  type PaymentConfirmedEvent,
  type PositionExitedEvent,
  type PrivateRealtimeEvent,
  type VerifiedPositionExit,
} from "./types";

export interface ScopeTicket {
  readonly signal: AbortSignal;
  assertCurrent(): void;
}

export interface PrivateHintDeps {
  scope: UserScope;
  ticket: ScopeTicket;
  networkPassphrase?: string;
  verifyPayment?: typeof verifyPendingPayment;
  reconcileCopyTrade?: (
    address: string,
    copyTradeId: string,
    deps: ReconcileDeps,
    opts?: { forceImmediate?: boolean },
  ) => Promise<{ claimed: boolean }>;
  checkTx?: ReconcileDeps["check"];
  confirmCopy?: ReconcileDeps["confirm"];
  onPassExpiring?: (event: Extract<PrivateRealtimeEvent, { type: "PASS_EXPIRING" }>) => void;
  onPerTraceConfirmed?: (event: PaymentConfirmedEvent) => void;
}

export type PositionExitedOutcome = { status: "triggered"; kind: "position-exited" } & VerifiedPositionExit;

export type HintRouteOutcome =
  | { status: "ignored"; reason: string }
  | { status: "triggered"; kind: "payment"; result: VerifyResult }
  | { status: "triggered"; kind: "payment-per-trace"; subscriptionId: string }
  | { status: "triggered"; kind: "copy-trade"; claimed: boolean }
  | { status: "triggered"; kind: "pass-expiring" }
  | PositionExitedOutcome;

/** reasoning-registry TraceAction tags that mean the agent left a position. */
const EXIT_ACTIONS: ReadonlySet<string> = new Set(["sell", "exit"]);

/**
 * Routes a validated private realtime event as a hint for the captured scope.
 * Never throws on stale scope; drops cleanly when `ticket.assertCurrent()` fails.
 */
export async function routePrivateRealtimeEvent(
  event: PrivateRealtimeEvent,
  deps: PrivateHintDeps,
): Promise<HintRouteOutcome> {
  const { scope, ticket } = deps;
  const wallet = scope.wallet;
  if (!wallet || !scope.sessionId) {
    return { status: "ignored", reason: "unauthenticated-scope" };
  }

  try {
    ticket.assertCurrent();
  } catch {
    return { status: "ignored", reason: "stale-scope" };
  }

  if (event.type === "PAYMENT_CONFIRMED") {
    return handlePaymentConfirmedHint(event.payload, wallet, deps);
  }

  if (event.type === "COPY_TRADE_CONFIRMED") {
    return handleCopyTradeConfirmedHint(event.payload, wallet, deps);
  }

  if (event.type === "POSITION_EXITED") {
    return handlePositionExitedHint(event.payload, deps);
  }

  // PASS_EXPIRING: informational item scoped to current identity.
  try {
    ticket.assertCurrent();
  } catch {
    return { status: "ignored", reason: "stale-scope" };
  }
  deps.onPassExpiring?.(event);
  return { status: "triggered", kind: "pass-expiring" };
}

async function handlePaymentConfirmedHint(
  payload: PaymentConfirmedEvent,
  wallet: string,
  deps: PrivateHintDeps,
): Promise<HintRouteOutcome> {
  if (payload.type === "PER_TRACE") {
    try {
      deps.ticket.assertCurrent();
    } catch {
      return { status: "ignored", reason: "stale-scope" };
    }
    deps.onPerTraceConfirmed?.(payload);
    return { status: "triggered", kind: "payment-per-trace", subscriptionId: payload.subscriptionId };
  }
  const network = deps.networkPassphrase ?? NETWORK_PASSPHRASE;
  const normalizedHash = payload.txHash.toLowerCase();
  const pending = listPending(wallet, network).find((p) => p.txHash.toLowerCase() === normalizedHash);
  if (!pending) {
    return { status: "ignored", reason: "unknown-pending-payment" };
  }
  if (pending.state === "verified" || pending.state === "failed-terminal") {
    return { status: "ignored", reason: "already-terminal" };
  }
  if (pending.amountRaw !== payload.amountRaw) {
    return { status: "ignored", reason: "amount-mismatch" };
  }

  try {
    deps.ticket.assertCurrent();
  } catch {
    return { status: "ignored", reason: "stale-scope" };
  }

  const verify = deps.verifyPayment ?? verifyPendingPayment;
  const result = await verify(pending);
  return { status: "triggered", kind: "payment", result };
}

async function handleCopyTradeConfirmedHint(
  payload: CopyTradeConfirmedEvent,
  wallet: string,
  deps: PrivateHintDeps,
): Promise<HintRouteOutcome> {
  const entries = readOutboxFromStorage(wallet) ?? [...readOutbox(wallet)];
  const entry = entries.find((e) => e.copyTradeId === payload.copyTradeId);
  if (!entry) {
    return { status: "ignored", reason: "unknown-copy-trade" };
  }
  if (isTerminal(entry) || entry.dismissed) {
    return { status: "ignored", reason: "already-terminal" };
  }
  if (entry.txHash && entry.txHash.toLowerCase() !== payload.txHash.toLowerCase()) {
    return { status: "ignored", reason: "hash-mismatch" };
  }

  try {
    deps.ticket.assertCurrent();
  } catch {
    return { status: "ignored", reason: "stale-scope" };
  }

  const reconcile = deps.reconcileCopyTrade ?? reconcileOutboxEntryCrossTab;
  const outcome = await reconcile(
    wallet,
    entry.copyTradeId,
    {
      now: Date.now,
      sessionId: deps.scope.sessionId,
      check: deps.checkTx ?? checkTransaction,
      confirm:
        deps.confirmCopy ??
        ((id, hash) => confirmCopyTrade(id, hash, { expectScope: deps.scope, signal: deps.ticket.signal })),
      fetchRow: (id) => getCopyTrade(id, { expectScope: deps.scope, signal: deps.ticket.signal }),
      report: (error) => reportError(error, { feature: "copy-trade" }),
      assertCurrent: () => deps.ticket.assertCurrent(),
    },
    { forceImmediate: true },
  );

  return { status: "triggered", kind: "copy-trade", claimed: outcome.claimed };
}


const STALE: HintRouteOutcome = { status: "ignored", reason: "stale-scope" };

function isStale(ticket: ScopeTicket): boolean {
  try {
    ticket.assertCurrent();
    return false;
  } catch {
    return true;
  }
}

/** Canonical decimal form of a u64 id, or null when it is not one. */
function canonicalU64(v: unknown): string | null {
  return isMarketId(v) ? BigInt(v).toString() : null;
}

/**
 * Confirms a POSITION_EXITED hint before anyone is told about it:
 * exitTraceId → backend trace → onChainTraceId → verified registry trace, and
 * marketId → backend market → onChainMarketId. The registry trace must be a
 * sell/exit on that same on-chain market. The scope is re-checked after every await.
 */
async function handlePositionExitedHint(
  payload: PositionExitedEvent,
  deps: PrivateHintDeps,
): Promise<HintRouteOutcome> {
  const { ticket } = deps;

  let trace: Pick<ReasoningTrace, "marketId" | "onChainTraceId">;
  try {
    trace = await (deps.getTrace ?? getBackendTrace)(payload.exitTraceId, { signal: ticket.signal });
  } catch {
    return isStale(ticket) ? STALE : { status: "ignored", reason: "exit-trace-unavailable" };
  }
  if (isStale(ticket)) return STALE;

  const onChainTraceId = canonicalU64(trace.onChainTraceId);
  if (!onChainTraceId || trace.marketId !== payload.marketId) {
    return { status: "ignored", reason: "exit-unanchored" };
  }

  let verified: Pick<VerifiedTrace, "marketId" | "action" | "check">;
  try {
    verified = await (deps.verifyTrace ?? fetchVerifiedTrace)(onChainTraceId, ticket.signal);
  } catch {
    return isStale(ticket) ? STALE : { status: "ignored", reason: "exit-unverified" };
  }
  if (isStale(ticket)) return STALE;
  if (verified.check.status !== "verified") {
    return { status: "ignored", reason: "exit-unverified" };
  }
  if (!EXIT_ACTIONS.has(String(verified.action).toLowerCase())) {
    return { status: "ignored", reason: "exit-action-mismatch" };
  }

  let market: Pick<Market, "onChainMarketId">;
  try {
    market = await (deps.getMarket ?? getBackendMarket)(payload.marketId);
  } catch {
    return isStale(ticket) ? STALE : { status: "ignored", reason: "exit-market-unavailable" };
  }
  if (isStale(ticket)) return STALE;

  const onChainMarketId = canonicalU64(market.onChainMarketId);
  if (!onChainMarketId) {
    return { status: "ignored", reason: "exit-market-unanchored" };
  }
  if (canonicalU64(verified.marketId) !== onChainMarketId) {
    return { status: "ignored", reason: "exit-market-mismatch" };
  }

  const exit: VerifiedPositionExit = { onChainMarketId, onChainTraceId, reason: payload.reason };
  deps.onPositionExited?.(exit);
  return { status: "triggered", kind: "position-exited", ...exit };
}
