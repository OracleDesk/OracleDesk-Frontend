import { describe, expect, it } from "vitest";
import { classifyPositionExited } from "../classify";

const OWNER = "GCM7WU3RADBCIKBLGPPAEYV5WHASWMEQX6BU524QR3QFWSE7BIWCXAIF";
const exit = { onChainMarketId: "12", onChainTraceId: "77", reason: "TAKE_PROFIT" };

describe("classifyPositionExited (#475)", () => {
  it("returns null when the wallet holds no shares in that market", () => {
    expect(classifyPositionExited(exit, OWNER, new Map())).toBeNull();
    expect(classifyPositionExited(exit, OWNER, new Map([["12", { yes: 0n, no: 0n }]]))).toBeNull();
    expect(classifyPositionExited(exit, OWNER, new Map([["13", { yes: 5n, no: 0n }]]))).toBeNull();
  });

  it("builds an item with a stable id for a held market", () => {
    const holdings = new Map([["12", { yes: 0n, no: 3n }]]);
    const first = classifyPositionExited(exit, OWNER, holdings, 1_000);
    const again = classifyPositionExited(exit, OWNER, holdings, 2_000);
    expect(first).toMatchObject({
      id: "position-exited:77",
      kind: "position-exited",
      owner: OWNER,
      marketId: "12",
      createdAt: 1_000,
      readAt: null,
      data: { reason: "TAKE_PROFIT", onChainTraceId: "77" },
    });
    expect(again?.id).toBe(first?.id);
  });
});
