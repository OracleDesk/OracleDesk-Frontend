import { describe, it, expect } from "vitest";
import {
  parseFreshness,
  classifyFreshness,
  INDEXER_LAG_LIMIT,
} from "@/lib/api/freshness";

const freshBlock = {
  freshness: {
    source: "indexed",
    asOfLedger: 1000,
    ledgerClosedAt: "2026-12-18T00:00:00Z",
    indexer: { lastLedger: 1000, lagLedgers: 0, stale: false },
  },
};

describe("Issue #489 — freshness classification", () => {
  it("parseFreshness reads a backend block", () => {
    const f = parseFreshness(freshBlock);
    expect(f).not.toBeNull();
    expect(f!.source).toBe("indexed");
    expect(f!.indexer!.stale).toBe(false);
  });

  it("parseFreshness returns null for missing/malformed meta", () => {
    expect(parseFreshness(null)).toBeNull();
    expect(parseFreshness(undefined)).toBeNull();
    expect(parseFreshness({})).toBeNull();
    expect(parseFreshness({ freshness: { source: "nope" } })).toBeNull();
  });

  it("indexer: null classifies as unknown", () => {
    const f = parseFreshness({ freshness: { source: "db", asOfLedger: null, indexer: null } });
    expect(classifyFreshness(f, false, null)).toEqual({
      kind: "unknown",
      reason: "indexer probe failed",
    });
  });

  it("indexer.stale: true classifies as lagging with lagLedgers", () => {
    const f = parseFreshness({
      freshness: { source: "indexed", asOfLedger: 990, indexer: { lastLedger: 990, lagLedgers: 42, stale: true } },
    });
    expect(classifyFreshness(f, false, null)).toEqual({ kind: "lagging", lagLedgers: 42 });
  });

  it("marketStale overrides even when indexer.stale is false", () => {
    const f = parseFreshness(freshBlock);
    expect(classifyFreshness(f, true, null).kind).toBe("lagging");
  });

  it("asOfLedger far behind chainLatest is lagging despite stale:false", () => {
    const f = parseFreshness(freshBlock);
    const out = classifyFreshness(f, false, 1000 + INDEXER_LAG_LIMIT + 10);
    expect(out).toEqual({ kind: "lagging", lagLedgers: INDEXER_LAG_LIMIT + 10 });
  });

  it("chainLatest null skips the cross-check (stays fresh)", () => {
    const f = parseFreshness(freshBlock);
    expect(classifyFreshness(f, false, null).kind).toBe("fresh");
  });

  it("missing freshness classifies as unknown, never fresh", () => {
    expect(classifyFreshness(null, false, null).kind).toBe("unknown");
  });
});
