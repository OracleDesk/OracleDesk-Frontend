import { describe, expect, it } from "vitest";
import { assertAllowedRequirement } from "../client";
import type { PaymentRequirements } from "@x402/core/types";

const baseRequirement: PaymentRequirements = {
  scheme: "exact",
  network: "stellar:testnet",
  amount: "1000000",
  payTo: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  asset: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
  maxTimeoutSeconds: 60,
  extra: {},
};

describe("x402 allow-list pinning (#514)", () => {
  it("accepts requirements matching the configured payee and asset allow-list", () => {
    expect(() =>
      assertAllowedRequirement(baseRequirement, {
        payees: [baseRequirement.payTo],
        assets: [baseRequirement.asset],
      }),
    ).not.toThrow();
  });

  it("rejects an untrusted payee or asset before signing", () => {
    expect(() =>
      assertAllowedRequirement(baseRequirement, {
        payees: ["GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB"],
        assets: [baseRequirement.asset],
      }),
    ).toThrow(/allow-list/);

    expect(() =>
      assertAllowedRequirement(baseRequirement, {
        payees: [baseRequirement.payTo],
        assets: ["CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB5G4"],
      }),
    ).toThrow(/allow-list/);
  });
});
