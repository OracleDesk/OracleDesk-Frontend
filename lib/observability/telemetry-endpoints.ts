import { API_URL } from "@/lib/stellar/config";

/**
 * Resolves vitals and CSP-report collector endpoints from validated config.
 * An empty or invalid value means "disabled", never a relative path.
 */
function resolve(raw: string | undefined, fallbackPath: string | null): string | null {
  const v = raw?.trim();
  if (v) {
    try {
      const u = new URL(v);
      return u.protocol === "https:" || u.hostname === "localhost" || u.hostname === "127.0.0.1"
        ? u.toString()
        : null;
    } catch {
      return null;
    }
  }
  return fallbackPath ? `${API_URL.replace(/\/$/, "")}${fallbackPath}` : null;
}

/** Vitals are off unless `NEXT_PUBLIC_VITALS_ENABLED=1`. */
export function vitalsEndpoint(): string | null {
  if (process.env.NEXT_PUBLIC_VITALS_ENABLED !== "1") return null;
  return resolve(process.env.NEXT_PUBLIC_VITALS_URL, "/telemetry/vitals");
}

export function cspReportEndpoint(): string | null {
  return resolve(process.env.NEXT_PUBLIC_CSP_REPORT_URL, null);
}

export function isVitalsConfigured(): boolean {
  return vitalsEndpoint() !== null;
}
