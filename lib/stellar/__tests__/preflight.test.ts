import { describe, expect, it } from "vitest";
import type { Market } from "../generated/market-core";
import {
  preflightBuy,
  preflightClosingWindow,
  preflightSell,
  type PreflightInput,
} from "../preflight";

function market(overrides: Partial<Market> = {}): Market {
  return {
    category: { tag: "Crypto", values: undefined },
    close_time: 1_000n,
    creator: "GCREATOR",
    fee_bps: 0,
    fees_accrued: 0n,
    lp_claimed: false,
    meta_uri: "",
    question_hash: Buffer.alloc(32),
    reserve_no: 100n,
    reserve_yes: 100n,
    resolution_hash: Buffer.alloc(32),
    sets_minted: 0n,
    status: { tag: "Open", values: undefined },
    ...overrides,
  };
}

function input(overrides: Partial<PreflightInput> = {}): PreflightInput {
  return {
    config: { paused: false },
    market: market(),
    position: { yes: 100n, no: 100n },
    ledgerNow: 900,
    ...overrides,
  };
}

describe("sell preflight", () => {
  it("rejects paused, non-open and exact-close-time markets", () => {
    expect(preflightSell(input({ config: { paused: true } }), "Yes", 1n, 1n)).toMatchObject({
      ok: false,
      failures: [{ code: "Paused" }],
    });
    expect(
      preflightSell(input({ market: market({ status: { tag: "Resolved", values: [{ tag: "Yes", values: undefined }] } }) }), "Yes", 1n, 1n),
    ).toMatchObject({ ok: false, failures: [{ code: "MarketNotOpen" }] });
    expect(preflightSell(input({ ledgerNow: 1_000 }), "Yes", 1n, 1n)).toMatchObject({
      ok: false,
      failures: [{ code: "MarketClosed" }],
    });
  });

  it("rejects insufficient shares and maps liquidity errors", () => {
    expect(preflightSell(input(), "Yes", 1n, 101n)).toMatchObject({
      ok: false,
      failures: [{ code: "InsufficientShares", contractErrorNumber: 13 }],
    });
    expect(preflightSell(input(), "Yes", 100n, 1n)).toMatchObject({
      ok: false,
      failures: [{ code: "InsufficientLiquidity", contractErrorNumber: 14 }],
    });
  });

  it("passes exact held shares and leaves stale positions unknown", () => {
    expect(preflightSell(input(), "Yes", 1n, 100n)).toEqual({ ok: true });
    expect(preflightSell(input({ positionIsStale: true }), "Yes", 1n, 100n)).toEqual({
      ok: "unknown",
      missing: ["fresh position"],
    });
  });
});

describe("buy and closing preflight", () => {
  it("rejects invalid buy amounts", () => {
    expect(preflightBuy(input(), 0n)).toMatchObject({
      ok: false,
      failures: [{ code: "InvalidAmount" }],
    });
  });

  it("warns when close_time is inside the signing window", () => {
    expect(preflightClosingWindow(input({ ledgerNow: 980 }), 30)).toMatchObject({
      ok: false,
      failures: [{ code: "MarketClosing" }],
    });
    expect(preflightClosingWindow(input({ ledgerNow: 970 }), 30)).toEqual({ ok: true });
  });
});
