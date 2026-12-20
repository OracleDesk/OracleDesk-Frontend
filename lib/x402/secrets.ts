export const PAYMENT_SECRET_KEY_RE = /^(payment[-_]?header|payment[-_]?signature|x[-_]?payment)$/i;

const X402_HEADER_RE = /(?:payment[-_]?signature|x[-_]?payment)\s*[:=]\s*[^\s,;]+/gi;
const X402_BASE64_JSON_RE = /\beyJ(?:e[A-Za-z0-9+/_-]|%2B|%2F){20,}={0,2}/gi;

export function looksLikeX402Payload(value: string): boolean {
  if (!value) return false;
  return X402_HEADER_RE.test(value) || X402_BASE64_JSON_RE.test(value);
}

export function redactX402(value: string): string {
  return value
    .replace(X402_HEADER_RE, "[x402-payment-redacted]")
    .replace(X402_BASE64_JSON_RE, "[x402-payment-redacted]");
}
