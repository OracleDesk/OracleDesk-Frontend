import { describe, expect, it } from "vitest";
import { API_ERROR_CODES } from "@/lib/errors/codes";
import { formatRawAllowancePayload } from "../allowance";

describe("raw allowance payload", () => {
  it("formats limits as raw base-unit strings without float precision loss", () => {
    const payload = formatRawAllowancePayload(50_000_000_001n, 10_000_000_001n);
    expect(payload).toEqual({
      dailyLimitRaw: "50000000001",
      perTraceLimitRaw: "10000000001",
    });
  });

  it("includes ALLOWANCE_PER_TRACE_LIMIT and INVALID_ALLOWANCE in API_ERROR_CODES", () => {
    expect(API_ERROR_CODES).toContain("ALLOWANCE_PER_TRACE_LIMIT");
    expect(API_ERROR_CODES).toContain("INVALID_ALLOWANCE");
  });
});
