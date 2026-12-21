import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/client";
import { API_ERROR_CODES } from "@/lib/errors/codes";
import { userMessage } from "@/lib/errors/display";
import { messageFor } from "@/lib/errors/messages";

describe("ApiError message parameters", () => {
  const pow = (details: unknown, retryAfter?: number) =>
    new ApiError({ code: "POW_REQUIRED", message: "x", details }, 429, retryAfter);

  it("interpolates allow-listed details, preferring Retry-After", () => {
    expect(pow({ seconds: 30 }).errorCode).toBe("api.POW_REQUIRED");
    expect(pow({ seconds: 30 }).message).toContain("30");
    expect(pow({ retryAfterSeconds: 9 }, 12).message).toContain("12");
  });

  it("never interpolates a hostile value", () => {
    const hostile = pow({ seconds: "{x, plural, other {#}}" });
    expect(hostile.message).not.toContain("plural");
    expect(userMessage(hostile)).toBe(hostile.message);
  });

  it("keeps the raw code of an unknown error", () => {
    const unknown = new ApiError({ code: "BRAND_NEW_CODE", message: "x" }, 400);
    expect(unknown.errorCode).toBe("api.HTTP_UNKNOWN");
    expect(unknown.code).toBe("BRAND_NEW_CODE");
  });

  it("has a message of its own for every known code", () => {
    const fallback = messageFor("api.HTTP_UNKNOWN");
    const unnamed = API_ERROR_CODES.filter((code) => code !== "HTTP_UNKNOWN" && messageFor(`api.${code}`) === fallback);
    expect(unnamed).toEqual([]);
  });
});
