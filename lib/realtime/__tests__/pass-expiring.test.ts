import { describe, it, expect } from "vitest";
import {
  assertRenewalAllowed,
  classifyPassExpiring,
  isPassExpiringEvent,
} from "../pass-expiring";

describe("pass-expiring (#477)", () => {
  it("validates PassExpiringEvent and maps duplicate notices to one inbox id", () => {
    expect(
      isPassExpiringEvent({
        subscriptionId: "sub_123",
        expiresAt: "2026-12-18T15:00:00.000Z",
      })
    ).toBe(true);
    expect(isPassExpiringEvent({ subscriptionId: "", expiresAt: "2026-12-18T15:00:00.000Z" })).toBe(false);
    expect(isPassExpiringEvent({ subscriptionId: "sub_123", expiresAt: "not-a-date", extra: 1 })).toBe(false);

    const a = classifyPassExpiring({
      subscriptionId: "sub_123",
      expiresAt: "2026-12-18T15:00:00.000Z",
    });
    const b = classifyPassExpiring({
      subscriptionId: "sub_123",
      expiresAt: "2026-12-18T15:05:00.000Z",
    });
    expect(a.kind).toBe("pass-expiring");
    expect(a.id).toBe(b.id);
  });

  it("blocks renewal when unfinished payment, queued pass, or recent attempt exists", () => {
    expect(() =>
      assertRenewalAllowed({
        hasUnfinishedPayment: true,
        hasQueuedPass: false,
        hasRecentAttempt: false,
      })
    ).toThrow();
    expect(() =>
      assertRenewalAllowed({
        hasUnfinishedPayment: false,
        hasQueuedPass: true,
        hasRecentAttempt: false,
      })
    ).toThrow();
    expect(() =>
      assertRenewalAllowed({
        hasUnfinishedPayment: false,
        hasQueuedPass: false,
        hasRecentAttempt: false,
      })
    ).not.toThrow();
  });
});
