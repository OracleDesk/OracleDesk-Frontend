import { getAnalyticsConsent } from "./analytics";
import { vitalsEndpoint } from "./telemetry-endpoints";
import { NETWORK_LABEL } from "@/lib/stellar/config";

export interface WebVitalMetric {
  id: string;
  name: "CLS" | "FCP" | "FID" | "INP" | "LCP" | "TTFB" | string;
  value: number;
  rating?: "good" | "needs-improvement" | "poor";
  delta?: number;
  navigationType?: string;
}

export interface SanitizedVitalPayload {
  schema: 1;
  id: string;
  name: string;
  value: number;
  rating?: string;
  delta?: number;
  path: string;
  buildId: string;
  network: string;
  timestamp: number;
}

/**
 * Remove query params, hashes, and identifiers from a path.
 * G/C/M StrKeys, 0x addresses, 64-hex hashes and numeric ids after known
 * dynamic segments are replaced; dynamic routes map to templates.
 */
export function sanitizePath(rawUrlOrPath: string): string {
  try {
    const url = new URL(rawUrlOrPath, "https://oracledesk.io");
    let pathname = url.pathname;
    // Dynamic route templates first so ids after them become :id / :n
    pathname = pathname
      .replace(/^\/agent\/[^/]+/, "/agent/:address")
      .replace(/^\/market\/[^/]+/, "/market/:id")
      .replace(/^\/tx\/[^/]+/, "/tx/:hash");
    const sanitized = pathname
      .replace(/\/[GCM][A-Z2-7]{55,68}(?=\/|$)/g, "/:id")
      .replace(/\/0x[0-9a-fA-F]{40,64}/g, "/:id")
      .replace(/\/[0-9a-fA-F]{64}(?=\/|$)/g, "/:hash")
      .replace(/\/\d{1,20}(?=\/|$)/g, "/:n");
    return sanitized;
  } catch {
    return "/";
  }
}

/**
 * Determine if current metric report should be sampled (default 10%).
 */
export function shouldSample(rate: number = 0.1, prng: () => number = Math.random): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return prng() < rate;
}

const SAMPLE_KEY = "oracledesk_vitals_sampled";

/**
 * Sampling decision is sticky per browser session so a sampled session
 * reports all metrics and an unsampled session reports none.
 */
export function sessionVitalsSampled(rate: number = 0.1, prng: () => number = Math.random): boolean {
  try {
    const stored = sessionStorage.getItem(SAMPLE_KEY);
    if (stored === "1" || stored === "0") return stored === "1";
    const pick = shouldSample(rate, prng);
    sessionStorage.setItem(SAMPLE_KEY, pick ? "1" : "0");
    return pick;
  } catch {
    return shouldSample(rate, prng);
  }
}

/**
 * Dispatch metric to the telemetry endpoint via sendBeacon or fetch keepalive.
 * Sends nothing unless consented, configured, and sampled this session.
 */
export function sendVitals(
  metric: WebVitalMetric,
  opts?: {
    endpoint?: string;
    sampleRate?: number;
    pathname?: string;
    isDev?: boolean;
    prng?: () => number;
  }
): boolean {
  const isDev = opts?.isDev ?? process.env.NODE_ENV === "development";
  const pathname = opts?.pathname ?? (typeof window !== "undefined" ? window.location.pathname : "/");
  const sampleRate = opts?.sampleRate ?? 0.1;

  if (isDev) {
    console.debug(`[Web-Vitals] ${metric.name}: ${Math.round(metric.value)}ms (${metric.rating ?? "unrated"})`);
    return true;
  }

  // Consent is read on every call so withdrawal takes effect immediately.
  if (!getAnalyticsConsent()) return false;

  const endpoint = opts?.endpoint ?? vitalsEndpoint();
  if (!endpoint) return false;

  if (!sessionVitalsSampled(sampleRate, opts?.prng)) return false;

  const payload: SanitizedVitalPayload = {
    schema: 1,
    id: metric.id,
    name: metric.name,
    value: metric.value,
    rating: metric.rating,
    delta: metric.delta,
    path: sanitizePath(pathname),
    buildId: process.env.NEXT_PUBLIC_BUILD_ID ?? "",
    network: NETWORK_LABEL,
    timestamp: Date.now(),
  };

  const body = JSON.stringify(payload);

  if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
    try {
      // CORS-safelisted content type; the backend parses the text body as JSON.
      const blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
      return navigator.sendBeacon(endpoint, blob);
    } catch {
      // Fallback to fetch if sendBeacon throws
    }
  }

  if (typeof fetch === "function") {
    void fetch(endpoint, {
      method: "POST",
      body,
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      keepalive: true,
      credentials: "omit",
    }).catch(() => {
      // Discard network errors on telemetry
    });
    return true;
  }

  return false;
}
