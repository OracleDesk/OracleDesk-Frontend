import { describe, expect, it } from "vitest";
import { contract as sdkContract, xdr, type rpc } from "@stellar/stellar-sdk";
import { ApiError } from "@/lib/api/client";
import { classifySequenceError, describeError, describeSubmission, toReportFields, UserFacingError } from "../errors";
import { rememberSpecErrors } from "../spec-errors";
import { NETWORK_LABEL } from "../config";

describe("describeError", () => {
  it("uses the verified fingerprint to disambiguate a reused market-core error number", () => {
    for (const [fingerprint, name] of [["legacy", "Insolvent"], ["develop", "InvalidWiring"]]) {
      const item = new xdr.ScSpecUdtErrorEnumCaseV0({ doc: "", name, value: 24 });
      const spec = xdr.ScSpecEntry.scSpecEntryUdtErrorEnumV0(
        new xdr.ScSpecUdtErrorEnumV0({ doc: "", lib: "", name: "Error", cases: [item] }),
      );
      rememberSpecErrors(fingerprint, [spec]);
      expect(describeError("Error(Contract, #24)", { deployedSpecFingerprint: fingerprint }).code).toBe(name);
    }
    expect(describeError("Error(Contract, #24)", { deployedSpecFingerprint: "unknown" }).code)
      .toBe("ContractError24");
  });

  it("maps market-core contract errors by code", () => {
    const slip = describeError(new Error("HostError: Error(Contract, #12)\nEvent log: ..."));
    expect(slip).toMatchObject({
      kind: "contract",
      code: "SlippageExceeded",
      errorCode: "contract.marketCore.SlippageExceeded",
    });
    expect(slip.message).toMatch(/price moved/i);

    const closed = describeError("simulation failed: Error(Contract, #9)");
    expect(closed).toMatchObject({
      kind: "contract",
      code: "MarketClosed",
      errorCode: "contract.marketCore.MarketClosed",
    });
    expect(closed.message).toMatch(/closed/i);
  });

  it("uses the contract's own table", () => {
    const treasuryTrade = describeError("Error(Contract, #5)", "treasury");
    expect(treasuryTrade.code).toBe("TradeCapExceeded");
    expect(treasuryTrade.errorCode).toBe("contract.treasury.TradeCapExceeded");

    const marketProb = describeError("Error(Contract, #5)", "marketCore");
    expect(marketProb.code).toBe("InvalidProbability");
    expect(marketProb.errorCode).toBe("contract.marketCore.InvalidProbability");
  });

  it("resolves a binding Err in the caller's table only", () => {
    const paused = new sdkContract.Err({ message: "Paused" });
    expect(describeError(paused, "treasury").errorCode).toBe("contract.treasury.Paused");
    expect(describeError(paused, "marketCore").errorCode).toBe("contract.marketCore.Paused");
    // Unauthorized belongs to resolver and reasoning-registry, not market-core.
    expect(describeError(new sdkContract.Err({ message: "Unauthorized" }), "marketCore").kind).toBe("unknown");
    expect(describeError({ error: { message: "SlippageExceeded" } }, "marketCore")).toMatchObject({
      code: "SlippageExceeded",
      evidence: "sdk-err",
    });
  });

  it("never guesses a contract error from a name in free text", () => {
    expect(describeError("Contract failed: Paused", "marketCore").kind).toBe("unknown");
    expect(describeError("Transaction failed: SlippageExceeded occurred in execution").kind).toBe("unknown");
    expect(describeError({ reason: "Paused by user" }).kind).toBe("unknown");
  });

  it("wrong-network message uses NETWORK_LABEL", () => {
    const wrongNet = describeError("wrong network detected");
    expect(wrongNet.kind).toBe("wrong-network");
    expect(wrongNet.errorCode).toBe("kind.wrong-network");
    expect(wrongNet.message).toBe(`Switch your wallet to ${NETWORK_LABEL} and try again.`);
  });

  it("maps unknown code in known table to generic contract message with number", () => {
    const unknownCode = describeError("Error(Contract, #9999)", "marketCore");
    expect(unknownCode.kind).toBe("contract");
    expect(unknownCode.message).toMatch(/error 9999/);
    expect(unknownCode.code).toBe("ContractError9999");
  });

  it("recognises wrong network error", () => {
    const wrongNet = describeError(new Error("Wrong network selected: switch to testnet"));
    expect(wrongNet.kind).toBe("wrong-network");
    expect(wrongNet.message).toMatch(/Testnet/);
  });

  it("recognises wallet rejection", () => {
    expect(describeError({ code: -4, message: "The user rejected this request." }).kind).toBe("rejected");
    expect(describeError(new Error("User declined access")).kind).toBe("rejected");
  });

  it("rejection beats trustline and balance text (precedence in both directions)", () => {
    const rejAndTrust = describeError("User rejected request because trustline entry is missing");
    expect(rejAndTrust.kind).toBe("rejected");

    const trustAndRej = describeError("trustline entry is missing: request was rejected by user");
    expect(trustAndRej.kind).toBe("rejected");
  });

  it("keeps unrelated text from looking like a rejection or an archived entry", () => {
    expect(describeError("Payment declined by issuer").kind).toBe("unknown");
    expect(describeError("Restore your session to continue").kind).toBe("unknown");
    expect(describeError({ code: -4, message: "User declined access" }).kind).toBe("rejected");
    // The SDK leaves `name` as "Error", so only the class name identifies this one.
    class ExpiredStateError extends Error {}
    expect(describeError(new ExpiredStateError("state expired")).kind).toBe("archived");
  });

  it("reports a backend ApiError under its own code, never as a contract error", () => {
    const described = describeError(new ApiError({ code: "UNAUTHORIZED", message: "Unauthorized" }, 401), "marketCore");
    expect(described).toMatchObject({ kind: "unknown", errorCode: "api.UNAUTHORIZED" });
    expect(described.contract).toBeUndefined();
  });

  it("records the evidence behind a contract error", () => {
    const described = describeError("HostError: Error(Contract, #12)");
    expect(described).toMatchObject({ code: "SlippageExceeded", evidence: "host-error" });
    expect(toReportFields(new UserFacingError(described)).evidence).toBe("host-error");
  });

  it("recognises balance and trustline failures before contract codes", () => {
    // A SAC failure inside market_core.buy carries the token's own code.
    expect(describeError("Error(Contract, #10) ... balance is not sufficient to spend").kind).toBe("insufficient-balance");
    expect(describeError("Error(Contract, #13) ... trustline entry is missing for account").kind).toBe("no-trustline");
  });

  it("textOf reads nested error.message and cause", () => {
    const innerError = new Error("insufficient balance in account");
    const outerError = new Error("Transaction simulation failed", { cause: innerError });
    expect(describeError(outerError).kind).toBe("insufficient-balance");

    const objectWithNestedMessage = {
      error: { message: "Wrong network detected" },
    };
    expect(describeError(objectWithNestedMessage).kind).toBe("wrong-network");
  });

  it("null and undefined map to unknown", () => {
    expect(describeError(null).kind).toBe("unknown");
    expect(describeError(undefined).kind).toBe("unknown");
  });

  it("falls back to a readable message", () => {
    expect(describeError(new TypeError("Failed to fetch")).kind).toBe("network");
    expect(describeError(42).message).toMatch(/something went wrong/i);
  });
});

describe("describeSubmission", () => {
  it("maps TRY_AGAIN_LATER and DUPLICATE", () => {
    const tryAgain = describeSubmission({
      status: "TRY_AGAIN_LATER",
      hash: "1234",
      latestLedger: 10,
      latestLedgerCloseTime: 100,
    } as rpc.Api.SendTransactionResponse);
    expect(tryAgain.kind).toBe("submission");
    expect(tryAgain.submission).toBe("try-again-later");

    const dup = describeSubmission({
      status: "DUPLICATE",
      hash: "1234",
      latestLedger: 10,
      latestLedgerCloseTime: 100,
    } as rpc.Api.SendTransactionResponse);
    expect(dup.kind).toBe("submission");
    expect(dup.submission).toBe("duplicate");
  });

  it("maps multisig submission codes txBadAuth, txBadAuthExtra, txTooLate and txBadSeq", () => {
    const makeError = (resultArm: () => xdr.TransactionResultResult) =>
      ({
        status: "ERROR",
        hash: "1234",
        latestLedger: 10,
        latestLedgerCloseTime: 100,
        errorResult: new xdr.TransactionResult({
          feeCharged: xdr.Int64.fromString("100"),
          result: resultArm(),
          ext: new xdr.TransactionResultExt(0),
        }),
      }) as unknown as rpc.Api.SendTransactionResponse;

    const badAuth = describeSubmission(makeError(() => xdr.TransactionResultResult.txBadAuth()));
    expect(badAuth.resultCode).toBe("txBadAuth");
    expect(badAuth.kind).toBe("bad-auth");
    expect(badAuth.message).toMatch(/more signatures/i);

    const badExtra = describeSubmission(makeError(() => xdr.TransactionResultResult.txBadAuthExtra()));
    expect(badExtra.resultCode).toBe("txBadAuthExtra");
    expect(badExtra.kind).toBe("bad-auth");
    expect(badExtra.message).toMatch(/extra signatures/i);

    const tooLate = describeSubmission(makeError(() => xdr.TransactionResultResult.txTooLate()));
    expect(tooLate.resultCode).toBe("txTooLate");
    expect(tooLate.message).toBe("This transaction expired before it was submitted. Prepare it again with a fresh quote.");

    const badSeq = describeSubmission(makeError(() => xdr.TransactionResultResult.txBadSeq()));
    expect(badSeq.resultCode).toBe("txBadSeq");
    expect(badSeq.kind).toBe("stale-sequence");
    expect(badSeq.message).toMatch(/sequence/i);

    const lowFee = describeSubmission(makeError(() => xdr.TransactionResultResult.txInsufficientFee()));
    expect(lowFee.resultCode).toBe("txInsufficientFee");

    const noXlm = describeSubmission(makeError(() => xdr.TransactionResultResult.txInsufficientBalance()));
    expect(noXlm.kind).toBe("insufficient-xlm");
    expect(noXlm.resultCode).toBe("txInsufficientBalance");
  });

  it("maps tx_bad_auth, tx_bad_auth_extra, tx_too_late and tx_bad_seq text", () => {
    expect(describeError("tx_bad_auth")).toMatchObject({ kind: "bad-auth", code: "tx_bad_auth" });
    expect(describeError("Transaction failed: txBadAuth")).toMatchObject({ kind: "bad-auth" });
    expect(describeError("tx_bad_auth_extra")).toMatchObject({ kind: "bad-auth", code: "tx_bad_auth_extra" });
    expect(describeError("tx_too_late")).toMatchObject({
      kind: "expired",
      message: "This transaction expired before it was submitted. Prepare it again with a fresh quote.",
    });
    expect(describeError("tx_bad_seq")).toMatchObject({ kind: "stale-sequence" });
  });

  it("falls through to contract errors on txFailed", () => {
    const failedContract = {
      status: "ERROR",
      hash: "1234",
      latestLedger: 10,
      latestLedgerCloseTime: 100,
      errorResult: new xdr.TransactionResult({
        feeCharged: xdr.Int64.fromString("100"),
        result: xdr.TransactionResultResult.txFailed([]),
        ext: new xdr.TransactionResultExt(0),
      }),
      message: "HostError: Error(Contract, #12)",
    } as unknown as rpc.Api.SendTransactionResponse;

    const result = describeSubmission(failedContract, "marketCore");
    expect(result.code).toBe("SlippageExceeded");
    expect(result.resultCode).toBe("txFailed");
    expect(result.submission).toBe("rejected-by-network");
  });
});

describe("describeError rate limiting", () => {
  it("maps HTTP 429 to a busy-network message", () => {
    const d = describeError(new Error("Request failed with status code 429"));
    expect(d).toMatchObject({ kind: "network", code: "rate-limited" });
    expect(d.message).toMatch(/busy right now/i);
    expect(describeError("Too Many Requests").code).toBe("rate-limited");
  });
});
