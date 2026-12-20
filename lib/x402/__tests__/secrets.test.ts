import { describe, expect, it } from "vitest";
import { looksLikeX402Payload, PAYMENT_SECRET_KEY_RE, redactX402 } from "../secrets";
import { redact } from "@/lib/diagnostics/redact";

describe("x402 secret redaction", () => {
  it("recognises paymentHeader and x-payment keys", () => {
    expect(PAYMENT_SECRET_KEY_RE.test("paymentHeader")).toBe(true);
    expect(PAYMENT_SECRET_KEY_RE.test("x-payment")).toBe(true);
  });

  it("redacts URL-encoded and inline x402 payloads", () => {
    const payload = "PAYMENT-SIGNATURE: eyJeABC%2BDEF%2FGHIJKLMNOPQRSTUVWXYZ";
    expect(looksLikeX402Payload(payload)).toBe(true);
    expect(redactX402(payload)).not.toContain("eyJe");
    expect(redact({ paymentHeader: "secret-header" })).toEqual({ paymentHeader: "[jwt]" });
  });
});
