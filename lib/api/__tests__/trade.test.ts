import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmCopyTrade } from "../trade";

const ID = "11111111-1111-4111-8111-111111111111";
const HASH = "a".repeat(64);
const record = {
  id: ID, traceId: "t1", marketId: "m1", direction: "YES", amountRaw: "10000000", status: "EXECUTED", txHash: HASH,
  ledger: 100, failureCode: null, expiresAt: null, confirmedAt: null, createdAt: "2026-10-20T10:00:00.000Z",
};
const respond = (data: unknown, status: number) =>
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, data, error: null }), { status })));

describe("confirmCopyTrade", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports a 202 as still confirming", async () => {
    respond({ status: "CONFIRMING", retryAfterSeconds: 5 }, 202);
    expect(await confirmCopyTrade(ID, HASH)).toEqual({ kind: "confirming", retryAfterSeconds: 5 });
  });

  it("reports an executed row, and a replayed pending row as confirming", async () => {
    respond(record, 200);
    expect((await confirmCopyTrade(ID, HASH)).kind).toBe("executed");
    respond({ ...record, status: "CONFIRMING" }, 200);
    expect((await confirmCopyTrade(ID, HASH)).kind).toBe("confirming");
  });
});
