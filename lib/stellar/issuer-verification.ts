import { rpcServer } from "./clients";
import { NETWORK_PASSPHRASE, STELLAR_TOML_DOMAINS, TESTNET_PASSPHRASE } from "./config";
import { validateHomeDomain } from "./home-domain";
import { parseStrictToml, TomlParseError } from "./toml";
import { DEFAULT_TOML_TIMEOUT_MS, fetchTomlText, MAX_TOML_BYTES } from "./toml-fetch";

export { validateHomeDomain } from "./home-domain";

/**
 * SEP-1 collateral asset issuer verification (issue #263).
 *
 * Performs a two-way check:
 * 1. Reads the issuer account's `home_domain` from Stellar RPC.
 * 2. Strictly validates the domain (plain public hostname, no IP/localhost/private).
 * 3. Fetches `https://<domain>/.well-known/stellar.toml` over HTTPS only,
 *    with `credentials: "omit"`, bounded body size, timeout, and HTTPS
 *    redirects restricted to the home domain or one of its subdomains.
 * 4. Parses the TOML strictly and requires a `[[CURRENCIES]]` entry matching
 *    BOTH `code` and `issuer`.
 *
 * Network/CORS/timeout failures produce `"unverifiable"` (distinct from
 * `"unverified"`).
 */

export const VERIFIED_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
export const FAILURE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
export const MAX_CACHE_ENTRIES = 64;
export const MAX_ORG_NAME_LENGTH = 120;

export type IssuerVerificationResult =
  | {
      status: "verified";
      issuer: string;
      code: string;
      homeDomain: string;
      tomlUrl?: string;
      orgName: string | null;
      checkedAt: number;
    }
  | {
      status: "unverified";
      reason:
        | "no-home-domain"
        | "invalid-domain"
        | "missing-currency"
        | "issuer-mismatch"
        | "malformed-toml"
        | "oversized"
        | "bad-redirect"
        | "http-error";
      detail: string;
      homeDomain?: string;
      checkedAt: number;
    }
  | {
      status: "unverifiable";
      reason: "network-or-cors" | "timeout" | "account-unavailable" | "csp-blocked";
      detail: string;
      homeDomain?: string;
      checkedAt: number;
    };

type IssuerVerificationResultWithoutCheckedAt = IssuerVerificationResult extends infer Result
  ? Result extends IssuerVerificationResult
    ? Omit<Result, "checkedAt">
    : never
  : never;

export interface VerifyIssuerDeps {
  loadHomeDomain?: (issuer: string) => Promise<string | null>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  maxBytes?: number;
  verifiedTtlMs?: number;
  failureTtlMs?: number;
  bypassCache?: boolean;
  allowedTomlDomains?: readonly string[];
}

import { PUBLIC_PASSPHRASE } from "../config/validate";

export function isMainnetPassphrase(passphrase: string = NETWORK_PASSPHRASE): boolean {
  return passphrase === PUBLIC_PASSPHRASE;
}

async function defaultLoadHomeDomain(issuer: string): Promise<string | null> {
  const account = await rpcServer().getAccountEntry(issuer);
  const raw = account.homeDomain();
  if (typeof raw === "string") return raw.trim() || null;
  if (raw && typeof (raw as Uint8Array).length === "number") {
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(raw as Uint8Array).replace(/\0+$/, "").trim();
    return decoded || null;
  }
  return null;
}

interface CacheEntry {
  result: IssuerVerificationResult;
  expiresAt: number;
}

const verificationCache = new Map<string, CacheEntry>();

export function clearIssuerVerificationCache(): void {
  verificationCache.clear();
}

function setBoundedCache(key: string, entry: CacheEntry): void {
  if (verificationCache.has(key)) {
    verificationCache.delete(key);
  } else if (verificationCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = verificationCache.keys().next().value;
    if (oldestKey !== undefined) verificationCache.delete(oldestKey);
  }
  verificationCache.set(key, entry);
}

/**
 * Verifies a classic Stellar asset issuer against its `home_domain`'s
 * `/.well-known/stellar.toml` (SEP-1).
 */
export async function verifyAssetIssuer(
  code: string,
  issuer: string,
  deps: VerifyIssuerDeps = {},
): Promise<IssuerVerificationResult> {
  const now = deps.now ?? Date.now;
  const cacheKey = `${code}:${issuer}`;
  const currentTime = now();

  if (!deps.bypassCache) {
    const cached = verificationCache.get(cacheKey);
    if (cached && currentTime < cached.expiresAt) {
      return cached.result;
    }
  }

  const verifiedTtlMs = deps.verifiedTtlMs ?? VERIFIED_CACHE_TTL_MS;
  const failureTtlMs = deps.failureTtlMs ?? FAILURE_CACHE_TTL_MS;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TOML_TIMEOUT_MS;
  const maxBytes = deps.maxBytes ?? MAX_TOML_BYTES;
  const loadHomeDomain = deps.loadHomeDomain ?? defaultLoadHomeDomain;
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;

  const cacheAndReturn = (result: IssuerVerificationResult): IssuerVerificationResult => {
    if (!deps.bypassCache) {
      const ttl = result.status === "verified" ? verifiedTtlMs : failureTtlMs;
      const offlineNetworkFailure =
        result.status === "unverifiable" &&
        result.reason === "network-or-cors" &&
        typeof navigator !== "undefined" &&
        navigator.onLine === false;
      if (!offlineNetworkFailure) setBoundedCache(cacheKey, { result, expiresAt: currentTime + ttl });
    }
    return result;
  };

  let rawDomain: string | null;
  try {
    rawDomain = await loadHomeDomain(issuer);
  } catch {
    return cacheAndReturn({
      status: "unverifiable",
      reason: "account-unavailable",
      detail: "Could not load the issuer account from Stellar RPC.",
      checkedAt: currentTime,
    });
  }

  if (!rawDomain) {
    return cacheAndReturn({
      status: "unverified",
      reason: "no-home-domain",
      detail: "The asset issuer account has no home_domain set.",
      checkedAt: currentTime,
    });
  }

  const domain = validateHomeDomain(rawDomain);
  if (!domain) {
    return cacheAndReturn({
      status: "unverified",
      reason: "invalid-domain",
      detail: "The issuer account's home_domain is not a valid public hostname.",
      checkedAt: currentTime,
    });
  }

  const fetched = await fetchTomlText(domain, { fetchImpl, timeoutMs, maxBytes });
  if (!fetched.ok) {
    const { failure } = fetched;
    const result: Omit<IssuerVerificationResult, "checkedAt"> = failure.kind === "bad-redirect"
      ? {
          status: "unverified",
          reason: "bad-redirect",
          homeDomain: domain,
          detail: `stellar.toml for ${domain} redirected to ${failure.finalUrl}, which is outside ${domain}.`,
        }
      : failure.kind === "http-error"
        ? { status: "unverified", reason: "http-error", homeDomain: domain, detail: `${domain} returned HTTP ${failure.status} for stellar.toml.` }
        : failure.kind === "oversized"
          ? { status: "unverified", reason: "oversized", homeDomain: domain, detail: `stellar.toml on ${domain} exceeded the ${maxBytes}-byte limit.` }
          : failure.kind === "timeout"
            ? { status: "unverifiable", reason: "timeout", homeDomain: domain, detail: `Timed out fetching stellar.toml from ${domain}.` }
            : { status: "unverifiable", reason: "network-or-cors", homeDomain: domain, detail: `Could not read stellar.toml from ${domain}. The server may be down, or it may be missing the Access-Control-Allow-Origin header that SEP-1 requires.` };
    return cacheAndReturn({ ...result, checkedAt: currentTime });
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = parseStrictToml(fetched.text);
  } catch (err) {
    return cacheAndReturn({
      status: "unverified",
      reason: "malformed-toml",
      homeDomain: domain,
      detail: err instanceof TomlParseError ? err.message : "Invalid stellar.toml syntax.",
      checkedAt: currentTime,
    });
  }

  const currencies = Array.isArray(parsed.CURRENCIES) ? parsed.CURRENCIES : [];
  let sawSameCodeDifferentIssuer = false;
  let matchedCurrency = false;

  for (const item of currencies) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    if (entry.code === code) {
      if (entry.issuer === issuer) {
        matchedCurrency = true;
        break;
      }
      sawSameCodeDifferentIssuer = true;
    }
  }

  if (!matchedCurrency) {
    return cacheAndReturn({
      status: "unverified",
      reason: sawSameCodeDifferentIssuer ? "issuer-mismatch" : "missing-currency",
      homeDomain: domain,
      detail: sawSameCodeDifferentIssuer
        ? `${domain}'s stellar.toml lists ${code} under a different issuer.`
        : `${domain}'s stellar.toml does not list ${code} for this issuer.`,
      checkedAt: currentTime,
    });
  }

  const doc = parsed.DOCUMENTATION;
  let orgName: string | null = null;
  if (doc && typeof doc === "object" && typeof (doc as Record<string, unknown>).ORG_NAME === "string") {
    const rawOrg = ((doc as Record<string, unknown>).ORG_NAME as string).trim();
    if (rawOrg) {
      orgName = rawOrg.slice(0, MAX_ORG_NAME_LENGTH);
    }
  }

  return cacheAndReturn({
    status: "verified",
    issuer,
    code,
    homeDomain: domain,
    tomlUrl: fetched.finalUrl,
    orgName,
    checkedAt: currentTime,
  });
}
