import { describe, expect, it } from "vitest";
import type { Market } from "../generated/market-core";
import { windowFromSettle, windowFromView } from "../redemption-window";

const market = (tag: "Open" | "Resolved" | "Void" = "Resolved") =>
  ({ status: { tag, values: undefined } }) as Market;

describe("redemption window", () => {
  it("distinguishes open, redeemable, closing-soon, finalizable, and closed", () => {
    expect(windowFromView({ market: market("Open"), lifecycle: { tag: "Open" } }, 1n).phase).toBe("open");
    expect(windowFromView({ market: market(), lifecycle: { tag: "Final" }, redeem_deadline: 1_000n }, 100n).phase).toBe("redeemable");
    expect(windowFromView({ market: market(), lifecycle: { tag: "Final" }, redeem_deadline: 1_000n }, 900n).phase).toBe("closing-soon");
    expect(windowFromView({ market: market(), lifecycle: { tag: "Final" }, redeem_deadline: 1_000n }, 1_000n).phase).toBe("finalizable");
    expect(windowFromView({ market: market(), lifecycle: { tag: "Closed" }, redeem_deadline: 1_000n }, 1_000n).phase).toBe("closed");
  });

  it("keeps missing settle state redeemable as legacy and derives the deadline when present", () => {
    expect(windowFromSettle(market(), null, 10n)).toEqual({ phase: "redeemable", deadline: null, legacy: true });
    expect(windowFromSettle(market(), { finalized_at: 100n, horizon_secs: 200n, closed: false }, 250n))
      .toEqual({ phase: "closing-soon", deadline: 300n, legacy: false });
    expect(windowFromSettle(market(), { finalized_at: 100n, horizon_secs: 200n, closed: true }, 400n).phase)
      .toBe("closed");
  });
});