import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { choosePositionActions } from "../position-action";
import type { HolderPosition } from "@/lib/stellar/my-positions";

const position: HolderPosition = {
  marketId: 1n,
  yes: 20n,
  no: 0n,
  market: {
    category: { tag: "Other", values: undefined },
    close_time: 100n,
    creator: "",
    fee_bps: 0,
    fees_accrued: 0n,
    lp_claimed: false,
    meta_uri: "",
    question_hash: Buffer.alloc(32),
    reserve_no: 1n,
    reserve_yes: 1n,
    resolution_hash: Buffer.alloc(32),
    sets_minted: 1n,
    status: { tag: "Open", values: undefined },
  },
  settlement: null,
  valueRaw: null,
  yesBps: null,
  archived: false,
};

describe("choosePositionActions", () => {
  it("closes the full balance of each side held in a tradable market", () => {
    expect(choosePositionActions(position, 99n)).toEqual([{ kind: "close", outcome: "Yes", shares: 20n }]);
    expect(choosePositionActions({ ...position, no: 5n }, 99n)).toEqual([
      { kind: "close", outcome: "Yes", shares: 20n },
      { kind: "close", outcome: "No", shares: 5n },
    ]);
  });

  it("keeps closed or unverified markets free of trade actions", () => {
    expect(choosePositionActions(position, 100n)).toEqual([{ kind: "awaiting-resolution" }]);
    expect(choosePositionActions(position, undefined)).toEqual([{ kind: "none" }]);
  });

  it("offers redemption for a final position and restoration for archived entries", () => {
    expect(choosePositionActions({ ...position, settlement: "void" }, undefined)).toEqual([{ kind: "redeem" }]);
    expect(choosePositionActions({ ...position, archived: true }, 99n)).toEqual([{ kind: "restore-first" }]);
    expect(choosePositionActions({ ...position, yes: 0n }, 99n)).toEqual([{ kind: "none" }]);
  });
});

it("keeps placeholder alerts out of market and portfolio pages", () => {
  for (const page of ["market", "portfolio", "portfolio/wallets"]) {
    const source = readFileSync(new URL(`../../../app/${page}/page.tsx`, import.meta.url), "utf8");
    expect(source).not.toMatch(/\balert\s*\(/);
  }
});
