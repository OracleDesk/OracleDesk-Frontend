import { describe, expect, it } from "vitest";
import {
  configuredOrigins,
  findFindings,
  normalizeEscapes,
  parseAllowlist,
} from "../lib/external-origins.mjs";
import { connectOrigins } from "../../lib/security/connect-origins.mjs";

const allowed = configuredOrigins({} as NodeJS.ProcessEnv);

describe("external origin scanner", () => {
  it("flags a link to fonts.googleapis.com", () => {
    const html = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Material+Symbols+Outlined">';
    const findings = findFindings(html, { allowedOrigins: allowed });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ origin: "https://fonts.googleapis.com", kind: "error", context: "fetch-like" });
  });

  it("flags an img src on an unknown host", () => {
    const html = '<img src="https://lh3.googleusercontent.com/aida-public/abc" alt="">';
    const findings = findFindings(html, { allowedOrigins: allowed });
    expect(findings[0]).toMatchObject({ origin: "https://lh3.googleusercontent.com", kind: "error" });
  });

  it("allows configured api and rpc origins", () => {
    const code = 'fetch("http://localhost:8000/api/v1/markets"); rpc("https://soroban-testnet.stellar.org");';
    expect(findFindings(code, { allowedOrigins: allowed })).toEqual([]);
  });

  it("uses the shared connect-src origins plus the explorer origin", () => {
    const env = {
      NEXT_PUBLIC_API_URL: "https://api.example.com/api/v1",
      NEXT_PUBLIC_STELLAR_RPC_URL: "https://rpc.example.com",
      NEXT_PUBLIC_STELLAR_RPC_URLS: "https://failover.example.com/rpc",
      NEXT_PUBLIC_IPFS_GATEWAY_URL: "https://gateway.example.com/ipfs",
      NEXT_PUBLIC_IPFS_TRUSTLESS_GATEWAYS: "https://trustless.example.com,https://gateway.example.com",
      NEXT_PUBLIC_STELLAR_TOML_DOMAINS: "centre.io,www.centre.io",
      NEXT_PUBLIC_X402_URL: "https://x402.example.com",
      NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: "project",
      NEXT_PUBLIC_STELLAR_EXPLORER_URL: "https://explorer.example.com/explorer/public",
      NODE_ENV: "production",
    };
    const expected = new Set(
      connectOrigins({
        apiUrl: env.NEXT_PUBLIC_API_URL,
        rpcUrls: [env.NEXT_PUBLIC_STELLAR_RPC_URL, env.NEXT_PUBLIC_STELLAR_RPC_URLS],
        ipfsGateways: [env.NEXT_PUBLIC_IPFS_GATEWAY_URL],
        trustlessGateways: ["https://trustless.example.com", "https://gateway.example.com"],
        x402Url: env.NEXT_PUBLIC_X402_URL,
        tomlDomains: ["centre.io", "www.centre.io"],
        walletConnect: true,
        dev: false,
      }).filter((origin) => origin !== "'self'"),
    );
    expected.add("https://explorer.example.com");
    expect(configuredOrigins(env as NodeJS.ProcessEnv)).toEqual(expected);
  });

  it("warns on plain string literals unless strict", () => {
    const code = 'const docs = "https://example.invalid/guide";';
    expect(findFindings(code, { allowedOrigins: allowed })[0].kind).toBe("warning");
    expect(findFindings(code, { allowedOrigins: allowed, strict: true })[0].kind).toBe("error");
  });

  it("allows reviewed namespace strings", () => {
    const svg = 'xmlns="http://www.w3.org/2000/svg"';
    const allowlist = parseAllowlist([{ origin: "http://www.w3.org", reason: "XML namespace" }]);
    expect(findFindings(svg, { allowedOrigins: allowed, allowlist })).toEqual([]);
  });

  it("handles escaped urls in rsc payloads", () => {
    const text = normalizeEscapes('"https:\\/\\/evil.example\\/x.js"');
    const findings = findFindings(text, { allowedOrigins: allowed });
    expect(findings[0].origin).toBe("https://evil.example");
  });

  it("requires a reason for every allowlist entry", () => {
    expect(() => parseAllowlist([{ origin: "https://example.com" }])).toThrow(/reason/);
  });
});
