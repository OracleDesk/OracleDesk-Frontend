import { describe, expect, it } from "vitest";
import { buyBreakdown } from "../buy-breakdown";
import { isArchivedStateError, simulateWithRestore } from "../archival";
import { classifyRecovery } from "../transaction-recovery";
import type { TxDescribedError } from "../errors";
import type { TxPhase } from "../tx-lifecycle";

describe("buy breakdown", () => {
  it("reports fee, net collateral and price impact from FPMM math", () => {
    const result = buyBreakdown(1_000_000n, 1_000_000n, 100_000n, 100n);
    expect(result.fee).toBe(1_000n);
    expect(result.net).toBe(99_000n);
    expect(result.sharesOut).toBeGreaterThan(0n);
    expect(result.priceImpactBps).toBeGreaterThan(0n);
  });
});

describe("transaction recovery", () => {
  it("uses structured result codes and phases rather than error text", () => {
    const failed = { name: "failed", hash: "hash", error: { kind: "submission", message: "error" } } satisfies TxPhase;
    const error = (details: Partial<TxDescribedError>): TxDescribedError => ({ kind: "unknown", message: "error", ...details });

    expect(classifyRecovery(error({ resultCode: "txInsufficientFee" }), failed)).toBe("fee-bump");
    expect(classifyRecovery(error({ submission: "try-again-later" }), failed)).toBe("fee-bump");
    expect(classifyRecovery(error({ resultCode: "txBadSeq" }), failed)).toBe("rebuild");
    expect(classifyRecovery(error({ resultCode: "txTooLate" }), failed)).toBe("rebuild");
    expect(classifyRecovery(error({ message: "timeout due to insufficient fee" }), failed)).toBe("none");
    expect(classifyRecovery(error({}), { name: "expired", hash: "hash", lastLedgerSeen: 10 })).toBe("rebuild");
    expect(classifyRecovery(error({}), { name: "stuck", hash: "hash", sinceLedger: 10, suggestedFee: 100n })).toBe("fee-bump");
  });
});

describe("archived state recovery", () => {
  it("restores and rebuilds when simulation exposes an archived entry", async () => {
    let attempts = 0;
    const build = async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("archived ledger entry");
      return {} as never;
    };
    // Build failures occur before an assembled transaction exists, so callers
    // can also use this predicate around their restore endpoint.
    expect(isArchivedStateError("archived ledger entry")).toBe(true);
    await expect(simulateWithRestore(build, async () => undefined)).resolves.toBeDefined();
    expect(attempts).toBe(2);
  });
});
