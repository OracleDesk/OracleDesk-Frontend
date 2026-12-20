import { describe, it, expect, vi } from "vitest";
import { readEntriesAtLedger } from "../consistent-entries";

describe("readEntriesAtLedger (#504)", () => {
  it("computes expiry per entry against its own readAtLedger", async () => {
    const fetchBatch = vi
      .fn()
      .mockResolvedValueOnce({
        latestLedger: 100,
        entries: [{ key: "k1", value: "v1", liveUntilLedgerSeq: 105 }],
      })
      .mockResolvedValueOnce({
        latestLedger: 110,
        entries: [{ key: "k2", value: "v2", liveUntilLedgerSeq: 109 }],
      });

    const result = await readEntriesAtLedger(["k1", "k2"], fetchBatch, 1);

    expect(result.entries[0]).toMatchObject({ readAtLedger: 100, expired: false });
    expect(result.entries[1]).toMatchObject({ readAtLedger: 110, expired: true });
    expect(result.snapshot.regressed).toBe(false);
  });

  it("retries once on ledger regression and reports snapshot.regressed if it persists", async () => {
    const fetchBatch = vi
      .fn()
      .mockResolvedValueOnce({ latestLedger: 200, entries: [{ key: "k1", value: "a", liveUntilLedgerSeq: 300 }] })
      .mockResolvedValueOnce({ latestLedger: 195, entries: [{ key: "k2", value: "b", liveUntilLedgerSeq: 300 }] })
      .mockResolvedValueOnce({ latestLedger: 205, entries: [{ key: "k1", value: "a", liveUntilLedgerSeq: 300 }] })
      .mockResolvedValueOnce({ latestLedger: 199, entries: [{ key: "k2", value: "b", liveUntilLedgerSeq: 300 }] });

    const result = await readEntriesAtLedger(["k1", "k2"], fetchBatch, 1);
    expect(fetchBatch).toHaveBeenCalledTimes(4);
    expect(result.snapshot.regressed).toBe(true);
  });
});
