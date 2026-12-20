import { describe, it, expect } from "vitest";
import { lifecycleOf, parseSettle, settleLedgerKey } from "../settle-phase";

describe("settle-phase (#483)", () => {
  it("distinguishes closed, finalized, past-deadline unfinalized, and open phases using ledger time", () => {
    expect(settleLedgerKey("M1")).toBe("Settle:M1");

    const closed = parseSettle({
      finalized: true,
      closed: true,
      deadlineLedger: 1000,
      winningOutcome: 1,
    });
    expect(lifecycleOf(closed, 1200)).toEqual({
      phase: "closed",
      urgent: false,
      forfeited: true,
    });

    const pastDeadline = parseSettle({
      finalized: false,
      closed: false,
      deadlineLedger: 1000,
      winningOutcome: null,
    });
    expect(lifecycleOf(pastDeadline, 1000)).toEqual({
      phase: "unfinalized",
      urgent: true,
      forfeited: false,
    });

    expect(lifecycleOf(null, 1500)).toEqual({
      phase: "open",
      urgent: false,
      forfeited: false,
    });
  });
});
