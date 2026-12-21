import { describe, it, expect, vi } from "vitest";
import { listPremiumDevices, renamePremiumDevice } from "../account";

describe("account devices API (#471)", () => {
  it("parses a two-device list and rejects invalid timestamps", async () => {
    const validFetcher = vi.fn().mockResolvedValue({
      json: async () => ({
        success: true,
        data: [
          {
            id: "d1",
            label: "Laptop",
            lastSeenAt: "2026-12-18T10:00:00.000Z",
            createdAt: "2026-12-01T10:00:00.000Z",
            revokedAt: null,
            revokeReason: null,
          },
          {
            id: "d2",
            label: null,
            lastSeenAt: "2026-12-17T10:00:00.000Z",
            createdAt: "2026-12-01T10:00:00.000Z",
            revokedAt: "2026-12-18T09:00:00.000Z",
            revokeReason: "EVICTED_LRU",
          },
        ],
      }),
    });

    const devices = await listPremiumDevices(validFetcher as unknown as typeof fetch);
    expect(devices).toHaveLength(2);
    expect(devices[1].revokeReason).toBe("EVICTED_LRU");

    const invalidFetcher = vi.fn().mockResolvedValue({
      json: async () => ({
        success: true,
        data: [
          {
            id: "d1",
            label: "Laptop",
            lastSeenAt: "not-iso",
            createdAt: "2026-12-01T10:00:00.000Z",
            revokedAt: null,
            revokeReason: null,
          },
        ],
      }),
    });

    await expect(
      listPremiumDevices(invalidFetcher as unknown as typeof fetch)
    ).rejects.toThrow();
  });

  it("rejects whitespace-only labels and caps labels at 64 characters", async () => {
    const fetcher = vi.fn().mockResolvedValue({});
    await expect(
      renamePremiumDevice("d1", "   ", fetcher as unknown as typeof fetch)
    ).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();

    const longLabel = "a".repeat(100);
    await renamePremiumDevice("d1", longLabel, fetcher as unknown as typeof fetch);
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body.label).toHaveLength(64);
  });
});
