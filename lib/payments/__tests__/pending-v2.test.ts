import { describe, expect, it } from "vitest";
import { pendingPaymentsKeyV2, savePending, listPending, updatePending } from "../pending";

describe("pending payments v2 scoping and verified guard", () => {
  it("scopes keys per networkHash and case-sensitive wallet", () => {
    const keyA = pendingPaymentsKeyV2("net1", "GWALLETA");
    const keyB = pendingPaymentsKeyV2("net1", "GWALLETB");
    expect(keyA).toBe("oracledesk_pending_payments_v2:net1:GWALLETA");
    expect(keyA).not.toBe(keyB);
  });

  it("never downgrades a verified record", () => {
    const hash = "a".repeat(64);
    savePending({
      txHash: hash,
      kind: "DAILY_PASS",
      amountRaw: "10000000",
      from: "GWALLETA",
      recipient: "GRECIP",
      networkPassphrase: "Test SDF Network ; September 2015",
      createdAt: Date.now(),
      attempts: 1,
      state: "verified",
    });
    updatePending(hash, { state: "failed-terminal" });
    const entries = listPending("GWALLETA", "Test SDF Network ; September 2015");
    expect(entries[0]?.state).toBe("verified");
  });
});
