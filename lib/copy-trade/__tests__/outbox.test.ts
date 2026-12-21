import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/client";
import type { CopyTradeRecord, CopyTradeStatus } from "@/lib/api/trade";
import { buyCheck, trader } from "@/lib/hooks/__tests__/copy-trade-fixture";
import {
  COPY_CONFIRM_RULES, MAX_CONFIRMING_REPLIES, readOutbox, reconcileEntry, reconcileFromServer,
  refreshOutbox, writeOutbox, type OutboxEntry,
} from "../outbox";

const HASH = "a".repeat(64);
const entry = (patch: Partial<OutboxEntry> = {}): OutboxEntry => ({
  copyTradeId: "copy-1", traceId: "t1", marketId: "m1", onChainMarketId: "7", outcome: "Yes",
  collateralInRaw: "10000000", state: "signed", txHash: HASH, attempts: 0, nextAttemptAt: 0, createdAt: Date.now(), ...patch,
});
const row = (status: CopyTradeStatus, patch: Partial<CopyTradeRecord> = {}): CopyTradeRecord => ({
  id: "copy-1", traceId: "t1", marketId: "m1", direction: "YES", amountRaw: "10000000", status, txHash: HASH,
  ledger: null, failureCode: null, expiresAt: null, confirmedAt: null, createdAt: new Date().toISOString(),
  market: { id: "m1", onChainMarketId: "7" }, ...patch,
});
const apiError = (code: string, status = 422) => new ApiError({ code, message: "x" }, status);
const deps = (error?: ApiError) => ({
  now: Date.now,
  sessionId: "session-a",
  check: vi.fn().mockResolvedValue(buyCheck()),
  confirm: error ? vi.fn().mockRejectedValue(error) : vi.fn().mockResolvedValue({ kind: "confirming", retryAfterSeconds: 5 }),
  fetchRow: vi.fn().mockResolvedValue(null),
  report: vi.fn(),
  assertCurrent: vi.fn(),
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-20T10:00:00Z"));
  const map = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k, v) } });
  refreshOutbox(trader);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  refreshOutbox(trader);
});

describe("confirm outcomes", () => {
  it("waits on a 202 without consuming the backoff", async () => {
    const next = await reconcileEntry(entry({ attempts: 2 }), trader, deps());
    expect(next).toMatchObject({ state: "confirming", attempts: 2, nextAttemptAt: Date.now() + 5000 });
  });

  it("checks the row on a repeated 202, and backs off past the cap", async () => {
    const d = deps();
    d.fetchRow.mockResolvedValue(row("EXECUTED"));
    expect((await reconcileEntry(entry({ confirmingCount: 1 }), trader, d)).state).toBe("confirmed");
    const capped = await reconcileEntry(entry({ confirmingCount: MAX_CONFIRMING_REPLIES }), trader, deps());
    expect(capped.attempts).toBe(1);
  });

  it.each(Object.entries(COPY_CONFIRM_RULES).filter(([code, rule]) => !rule.verify && code !== "COPY_TRADE_TX_FAILED"))(
    "stops on %s",
    async (code, rule) => {
      const next = await reconcileEntry(entry(), trader, deps(apiError(code)));
      expect(next).toMatchObject({ state: rule.state, messageKey: rule.messageKey, failureCode: code });
    },
  );

  it("trusts COPY_TRADE_TX_FAILED only when the chain agrees", async () => {
    const agree = deps(apiError("COPY_TRADE_TX_FAILED"));
    agree.check.mockResolvedValueOnce(buyCheck()).mockResolvedValueOnce({ kind: "failed", resultCode: "txFailed" });
    expect((await reconcileEntry(entry(), trader, agree)).state).toBe("abandoned");

    const disagree = deps(apiError("COPY_TRADE_TX_FAILED"));
    expect((await reconcileEntry(entry(), trader, disagree)).state).toBe("confirming");
    expect(disagree.report).toHaveBeenCalledOnce();
  });

  it.each([
    ["COPY_TRADE_ALREADY_CONFIRMED", row("EXECUTED"), "confirmed"],
    ["COPY_TRADE_TX_ALREADY_USED", row("EXECUTED", { txHash: "b".repeat(64) }), "mismatch"],
    ["COPY_TRADE_STATE_CHANGED", row("EXPIRED"), "abandoned"],
    ["COPY_TRADE_INVALID_STATE", row("CANCELLED"), "abandoned"],
  ])("verifies %s against the server row", async (code, server, state) => {
    const d = deps(apiError(code, 409));
    d.fetchRow.mockResolvedValue(server);
    expect((await reconcileEntry(entry(), trader, d)).state).toBe(state);
  });
});

describe("reconcileFromServer", () => {
  const sync = (rows: CopyTradeRecord[], known = true) =>
    reconcileFromServer(trader, {
      list: async ({ status }) => ({ items: rows.filter((r) => r.status === status), total: 1 }),
      isKnownMarket: async () => known,
      now: Date.now,
    });

  it("restores an in-flight copy once, with string amounts", async () => {
    await Promise.all([sync([row("CONFIRMING")]), sync([row("CONFIRMING")])]);
    expect(readOutbox(trader)).toHaveLength(1);
    expect(readOutbox(trader)[0]).toMatchObject({ state: "signed", collateralInRaw: "10000000" });
  });

  it("never downgrades a confirmed entry", async () => {
    writeOutbox(trader, [entry({ state: "confirmed" })]);
    await sync([row("CONFIRMING")]);
    expect(readOutbox(trader)[0].state).toBe("confirmed");
  });

  it("skips rows from unknown markets or without an on-chain id", async () => {
    expect((await sync([row("PENDING")], false)).skipped).toBe(1);
    expect((await sync([row("PENDING", { market: { id: "m1", onChainMarketId: null } })])).skipped).toBe(1);
    expect(readOutbox(trader)).toEqual([]);
  });
});
