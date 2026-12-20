import { Address, Asset, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { makeLpMarket } from "./fixtures/lp-market";
import { CONTRACTS } from "../config";
import { assertEffectsMatchIntent, decodeStateChanges, resolveSimulatedEffect, type Effect } from "../state-changes";

const source = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
const usdc = new Asset("USDC", issuer);
const marketId = 7n;

function trustline(asset: Asset, before: bigint, after: bigint) {
  const accountId = Keypair.fromPublicKey(source).xdrPublicKey();
  const assetXdr = asset.toTrustLineXDRObject();
  const key = xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId, asset: assetXdr }));
  const ledgerEntry = (amount: bigint) => new xdr.LedgerEntry({
    lastModifiedLedgerSeq: 1,
    data: xdr.LedgerEntryData.trustline(new xdr.TrustLineEntry({
      accountId, asset: assetXdr, balance: xdr.Int64.fromString(String(amount)), limit: xdr.Int64.fromString("100"),
      flags: 1, ext: new xdr.TrustLineEntryExt(0),
    })),
    ext: new xdr.LedgerEntryExt(0),
  });
  return { type: 1, key, before: ledgerEntry(before), after: ledgerEntry(after) };
}

function auxiliary(variant: string, id: bigint) {
  const data = new xdr.LedgerKeyContractData({
    contract: Address.fromString(CONTRACTS.marketCore).toScAddress(),
    durability: xdr.ContractDataDurability.persistent(),
    key: xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol(variant),
      nativeToScVal(id, { type: "u64" }),
    ]),
  });
  return { type: 1, key: xdr.LedgerKey.contractData(data), before: null, after: null };
}

function balance(holder: string, delta: bigint): Effect {
  return { kind: "usdc-balance", holder, before: 50n, after: 50n + delta, via: "sac-balance" };
}

const position: Effect = {
  kind: "position", marketId, holder: source, before: { yes: 0n, no: 0n }, after: { yes: 15n, no: 0n },
};

describe("transaction effect verification", () => {
  const buy = { market_id: "7", outcome: "Yes", collateral_in: "10", min_shares_out: "14" };

  it("accepts a conserved buy with the expected position and same-market oracle bookkeeping", () => {
    const effects = [
      ...decodeStateChanges([trustline(usdc, 50n, 40n), auxiliary("OracleV2", marketId)], { usdc }),
      balance(CONTRACTS.marketCore, 10n), position,
    ];
    expect(() => assertEffectsMatchIntent("buy", buy, effects, source)).not.toThrow();
  });

  it("requires a position for the intended market", () => {
    const effects = [balance(source, -10n), balance(CONTRACTS.marketCore, 10n)];
    expect(() => assertEffectsMatchIntent("buy", buy, effects, source)).toThrow("Expected one position");
    expect(() => assertEffectsMatchIntent("buy", buy, [...effects, { ...position, marketId: 8n }], source))
      .toThrow("Expected one position");
  });

  it("rejects an unrelated asset and out-of-scope bookkeeping", () => {
    const effects = [balance(source, -10n), balance(CONTRACTS.marketCore, 10n), position];
    const unrelated = decodeStateChanges([trustline(new Asset("EURC", issuer), 50n, 40n)], { usdc });
    expect(() => assertEffectsMatchIntent("buy", buy, [...effects, ...unrelated], source)).toThrow("unknown ledger data");
    for (const entry of [auxiliary("FeeTerms", 7n), auxiliary("OracleV2", 8n)]) {
      expect(() => assertEffectsMatchIntent("buy", buy, [...effects, ...decodeStateChanges([entry], { usdc })], source))
        .toThrow("Unexpected marketCore");
    }
  });

  it("checks the exact payout and accepts a losing position clearing without a USDC transfer", () => {
    const cleared = { ...position, before: position.after, after: position.before };
    const intent = { market_id: "7" };
    expect(() => assertEffectsMatchIntent("redeem", intent, [cleared], source, { expectedPayout: 0n })).not.toThrow();
    expect(() => assertEffectsMatchIntent("redeem", intent, [cleared], source, { expectedPayout: 7n })).toThrow("expected 7");
    expect(() => assertEffectsMatchIntent("redeem", intent, [
      cleared, balance(source, 7n), balance(CONTRACTS.marketCore, -7n),
    ], source, { expectedPayout: 7n })).not.toThrow();
  });

  it("checks the LP payout against both balances and the market's claim flag", () => {
    const market = makeLpMarket({ creator: source, status: { tag: "Void", values: undefined } });
    const claim: Effect = {
      kind: "market", marketId, before: market, after: { ...market, lp_claimed: true },
    };
    const intent = { market_id: "7" };
    const payout = [balance(source, 10n), balance(CONTRACTS.marketCore, -10n)];
    expect(() => assertEffectsMatchIntent("pool-claim", intent, [claim, ...payout], source, {
      simulatedPayout: 10n,
    })).not.toThrow();
    expect(() => assertEffectsMatchIntent("pool-claim", intent, [claim, ...payout], source, {
      simulatedPayout: 11n,
    })).toThrow("expected 11");
    expect(() => assertEffectsMatchIntent("pool-claim", intent, [
      { ...claim, after: market }, ...payout,
    ], source, { simulatedPayout: 10n })).toThrow("claim flag");
  });

  it("binds the new LP and leaves every other market field unchanged", () => {
    const market = makeLpMarket({ creator: source });
    const newCreator = Keypair.random().publicKey();
    const transfer: Effect = {
      kind: "market", marketId, before: market, after: { ...market, creator: newCreator },
    };
    const intent = { market_id: "7", new_creator: newCreator };
    expect(() => assertEffectsMatchIntent("lp-transfer", intent, [transfer], source)).not.toThrow();
    expect(() => assertEffectsMatchIntent("lp-transfer", intent, [
      { ...transfer, after: { ...market, creator: newCreator, close_time: 50n } },
    ], source)).toThrow("LP recipient");
  });

  it("uses the resolver state change to identify an open fallback", () => {
    const state: Effect = {
      kind: "contract-aux", contract: "resolver", variant: "State", marketId,
      before: null, after: ["HybridFallbackOpen"], change: 1,
    };
    expect(resolveSimulatedEffect("resolver-fallback", [state], marketId)).toEqual({ kind: "fallback-opened" });
    expect(() => resolveSimulatedEffect("resolver-expire", [state], marketId)).toThrow("market's status");
  });
});
