import { describe, expect, it } from "vitest";
import { DAY_MS, derivePassWindow } from "../pass-window";

describe("derivePassWindow", () => {
  it("stacks consecutive CONFIRMED daily passes and ignores FAILED/PENDING", () => {
    const t0 = Date.UTC(2026, 4, 1, 0, 0, 0);
    const window = derivePassWindow(
      {
        events: [
          { type: "DAILY_PASS", status: "CONFIRMED", createdAt: new Date(t0).toISOString() },
          { type: "DAILY_PASS", status: "CONFIRMED", createdAt: new Date(t0 + 60_000).toISOString() },
          { type: "DAILY_PASS", status: "FAILED", createdAt: new Date(t0 + 3 * DAY_MS).toISOString() },
        ],
      },
      new Date(t0 + DAY_MS + 1000),
    );
    expect(window.active).toBe(true);
    expect(window.endsAt?.getTime()).toBe(t0 + 2 * DAY_MS);
    expect(window.source).toBe("events");
  });

  it("prefers an ACTIVE backend subscription when present", () => {
    const t0 = Date.UTC(2026, 4, 1, 0, 0, 0);
    const window = derivePassWindow(
      {
        subscription: {
          id: "sub-1",
          status: "ACTIVE",
          startsAt: new Date(t0).toISOString(),
          endsAt: new Date(t0 + 2 * DAY_MS).toISOString(),
        },
      },
      new Date(t0 + 1000),
    );
    expect(window.active).toBe(true);
    expect(window.source).toBe("subscription");
  });
});
