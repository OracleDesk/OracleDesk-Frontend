import { describe, it, expect } from "vitest";
import { isPremiumDeviceEvictedEvent } from "../premium-device-evicted";

describe("isPremiumDeviceEvictedEvent (#471)", () => {
  it("accepts valid payload and rejects extra keys or >64 char labels", () => {
    expect(isPremiumDeviceEvictedEvent({ deviceId: "d1", label: null })).toBe(true);
    expect(isPremiumDeviceEvictedEvent({ deviceId: "d1", label: "a".repeat(65) })).toBe(false);
    expect(isPremiumDeviceEvictedEvent({ deviceId: "d1", label: null, extra: true })).toBe(false);
  });
});
