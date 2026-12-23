import { describe, expect, it } from "vitest";
import { marketLedgerKey } from "../ledger-entries";
import { classifyFootprintSimError, planFootprintBatches } from "../footprint-batches";

const success = { minResourceFee: "0" } as never;

describe("planFootprintBatches", () => {
  it("keeps both halves when a batch exceeds resource limits", async () => {
    const keys = Array.from({ length: 30 }, (_, index) => marketLedgerKey(BigInt(index + 1)));
    const plan = await planFootprintBatches(keys, async (batch) =>
      batch.length > 8
        ? { ok: false, reason: "resource", error: "Resource limit exceeded" }
        : { ok: true, sim: success },
    );

    const planned = plan.batches.flatMap((batch) => batch.keys).map((key) => key.toXDR("base64"));
    expect(planned).toHaveLength(keys.length);
    expect(new Set(planned)).toEqual(new Set(keys.map((key) => key.toXDR("base64"))));
    expect(plan.rejected).toEqual([]);
  });

  it("isolates a non-resource bad key without dropping its neighbors", async () => {
    const keys = Array.from({ length: 16 }, (_, index) => marketLedgerKey(BigInt(index + 1)));
    const badKey = keys[12].toXDR("base64");
    const plan = await planFootprintBatches(keys, async (batch) => {
      if (batch.some((key) => key.toXDR("base64") === badKey)) {
        return { ok: false, reason: "failed", error: "Foreign ledger key" };
      }
      return { ok: true, sim: success };
    });

    expect(plan.batches.flatMap((batch) => batch.keys)).toHaveLength(15);
    expect(plan.rejected).toEqual([{ key: keys[12], error: "Foreign ledger key" }]);
  });

  it("deduplicates keys and rejects a single oversized entry", async () => {
    const key = marketLedgerKey(1n);
    const plan = await planFootprintBatches([key, key], async () => ({
      ok: false,
      reason: "resource",
      error: "ExceededLimit",
    }));
    expect(plan.batches).toEqual([]);
    expect(plan.rejected).toEqual([{ key, error: "This entry is too large to fit in a transaction." }]);
  });

  it("classifies only known resource-limit messages as splittable", () => {
    expect(classifyFootprintSimError("ExceededLimit: ledger footprint")).toBe("resource");
    expect(classifyFootprintSimError("Budget exceeded")).toBe("resource");
    expect(classifyFootprintSimError("invalid ledger key")).toBe("failed");
  });
});