import { messageFor } from "./messages";
import { describeError, UserFacingError } from "@/lib/stellar/errors";
import { ApiError, apiMessageParams } from "@/lib/api/client";

/**
 * Returns a stable, localized, user-appropriate error message for any error.
 * Extracts stable errorCodes from UserFacingError and ApiError, otherwise delegates
 * to describeError.
 */
export function userMessage(err: unknown): string {
  if (err instanceof UserFacingError) {
    if (err.described.errorCode) {
      return messageFor(err.described.errorCode, err.described.params);
    }
    return err.described.message;
  }

  if (err instanceof ApiError) {
    return messageFor(err.errorCode, apiMessageParams(err.errorCode, err.details, err.retryAfterSeconds));
  }

  // Duck typing for errors crossing boundaries
  if (err && typeof err === "object") {
    const obj = err as Record<string, unknown>;
    if (obj.name === "UserFacingError" && obj.described && typeof obj.described === "object") {
      const desc = obj.described as { errorCode?: string; params?: Record<string, string | number>; message?: string };
      if (desc.errorCode) {
        return messageFor(desc.errorCode, desc.params);
      }
      if (desc.message) return desc.message;
    }
    if (obj.name === "ApiError" && typeof obj.errorCode === "string") {
      const retryAfter = typeof obj.retryAfterSeconds === "number" ? obj.retryAfterSeconds : undefined;
      return messageFor(obj.errorCode, apiMessageParams(obj.errorCode, obj.details, retryAfter));
    }
  }

  return describeError(err).message;
}
