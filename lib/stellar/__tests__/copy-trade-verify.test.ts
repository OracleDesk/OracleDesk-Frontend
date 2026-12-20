import { Keypair, MuxedAccount, Account } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { verifyCopyPayload } from "../copy-trade-verify";

const trader = Keypair.random().publicKey();
const marketCoreId = "market-core";
const payload = {
  contractId: marketCoreId, onChainMarketId: "7", outcome: "Yes" as const,
  collateralInRaw: "100", userWallet: trader, traceReference: "trace-cid",
};
const evidence = {
  trace: { marketId: "7", ipfsCid: "trace-cid", action: "Buy" },
  contentEdge: 0.12,
  quote: {
    traceId: "trace", marketId: "market", onChainMarketId: "7", outcome: "Yes" as const,
    collateralInRaw: "100", impact: null,
  },
};
const base = { payload, evidence, marketCoreId, local: { trader, collateralIn: 100n } };

describe("copy trade evidence", () => {
  it("accepts matching evidence and resolves a muxed wallet to its base account", () => {
    expect(verifyCopyPayload(base)).toEqual({ ok: true });
    const muxed = new MuxedAccount(new Account(trader, "0"), "1");
    expect(verifyCopyPayload({ ...base, payload: {
      ...payload, userWallet: Keypair.random().publicKey(), userWalletMuxed: muxed.accountId(),
    } })).toEqual({ ok: true });
  });

  it.each([
    [{ ...evidence, trace: { ...evidence.trace, marketId: "8" } }, "COPY_MARKET_MISMATCH"],
    [{ ...evidence, contentEdge: -0.12 }, "COPY_OUTCOME_MISMATCH"],
    [{ ...evidence, contentEdge: 0 }, "COPY_TRACE_UNVERIFIED"],
    [{ ...evidence, trace: { ...evidence.trace, ipfsCid: "different-cid" } }, "COPY_TRACE_REFERENCE_MISMATCH"],
    [{ ...evidence, trace: { ...evidence.trace, action: "Sell" } }, "COPY_TRACE_ACTION"],
    [{ ...evidence, quote: { ...evidence.quote, collateralInRaw: "101" } }, "COPY_QUOTE_MISMATCH"],
  ] as const)("rejects inconsistent evidence with %s", (changed, code) => {
    expect(verifyCopyPayload({ ...base, evidence: changed })).toEqual({ ok: false, code });
  });
});
