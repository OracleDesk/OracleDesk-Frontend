import { describe, it, expect, beforeEach } from "vitest";
import {
  reportFreshness,
  getIndexerFreshness,
  resetIndexerFreshness,
} from "@/lib/health/indexer-freshness";

describe("Issue #489 — indexer freshness hysteresis", () => {
  beforeEach(() => {
    resetIndexerFreshness();
  });

  it("starts unknown", () => {
    expect(getIndexerFreshness().kind).toBe("unknown");
  });

  it("switches to lagging immediately", () => {
    reportFreshness({ kind: "lagging", lagLedgers: 50 }, 0);
    expect(getIndexerFreshness()).toEqual({ kind: "lagging", lagLedgers: 50 });
  });

  it("one fresh after lagging stays lagging", () => {
    reportFreshness({ kind: "lagging", lagLedgers: 50 }, 0);
    reportFreshness({ kind: "fresh" }, 100);
    expect(getIndexerFreshness().kind).toBe("lagging");
  });

  it("two fresh reports 15s apart switch to fresh", () => {
    reportFreshness({ kind: "lagging", lagLedgers: 50 }, 0);
    reportFreshness({ kind: "fresh" }, 1_000);
    reportFreshness({ kind: "fresh" }, 1_000 + 15_000);
    expect(getIndexerFreshness().kind).toBe("fresh");
  });

  it("unknown never overrides confirmed lagging", () => {
    reportFreshness({ kind: "lagging", lagLedgers: 20 }, 0);
    reportFreshness({ kind: "unknown", reason: "x" }, 100);
    expect(getIndexerFreshness().kind).toBe("lagging");
  });
});
