const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const INT_OR_HEX_IP_RE = /^(?:0x[0-9a-f]+|\d+)$/i;

/** Strictly validates a Stellar home_domain as a plain public hostname. */
export function validateHomeDomain(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 253) return null;
  if (/[\s/:?#@\\[\]]/.test(trimmed)) return null;
  if (trimmed.startsWith(".") || trimmed.endsWith(".")) return null;

  const lower = trimmed.toLowerCase();
  if (
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".localdomain") ||
    lower.endsWith(".internal") ||
    lower.endsWith(".arpa")
  ) {
    return null;
  }

  if (IPV4_RE.test(lower) || INT_OR_HEX_IP_RE.test(lower)) return null;

  const labels = lower.split(".");
  if (labels.length < 2) return null;
  if (!labels.every((label) => HOST_LABEL_RE.test(label))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;

  return lower;
}
