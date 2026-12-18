import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildCsp, securityHeaderSet } from "../lib/security/csp.ts";
import { connectOrigins } from "../lib/security/connect-origins.mjs";

const outDir = path.resolve(process.argv[2] || "out");
const INLINE_SCRIPT_RE = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi;

function walkHtml(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) results.push(...walkHtml(full));
    else if (full.endsWith(".html")) results.push(full);
  }
  return results;
}

function escapeAttr(value) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function routeOf(file) {
  const rel = path.relative(outDir, file).replace(/\\/g, "/");
  if (rel === "index.html") return "/";
  if (rel.endsWith("/index.html")) return `/${rel.slice(0, -"/index.html".length)}`;
  return `/${rel}`;
}

const reportUri = process.env.NEXT_PUBLIC_CSP_REPORT_URL?.trim() || "";
const mode = process.env.NEXT_PUBLIC_CSP_MODE === "report-only" ? "report-only" : "enforce";
const cspHeaderName = mode === "report-only" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy";

const connectSources = connectOrigins({
  apiUrl: process.env.NEXT_PUBLIC_API_URL || "",
  rpcUrls: [],
  ipfsGateways: [],
  trustlessGateways: [],
  x402Url: process.env.NEXT_PUBLIC_X402_URL || "",
  tomlDomains: [],
  walletConnect: Boolean(process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID),
  dev: false,
});

const baseHeaders = securityHeaderSet({ dev: false, reportUri });
const headerLines = [];

for (const file of walkHtml(outDir)) {
  let html = readFileSync(file, "utf8");
  const hashes = [];
  for (const [, attrs, body] of html.matchAll(INLINE_SCRIPT_RE)) {
    if (/type=["']application\/(ld\+)?json["']/i.test(attrs)) continue;
    hashes.push("sha256-" + createHash("sha256").update(body, "utf8").digest("base64"));
  }
  const uniqueHashes = [...new Set(hashes)];
  const metaCsp = buildCsp({
    connectSources,
    reportUri,
    strategy: "hashes",
    target: "meta",
    scriptHashes: uniqueHashes,
    dev: false,
  });
  html = html.replace(
    /<head([^>]*)>/i,
    `<head$1><meta http-equiv="Content-Security-Policy" content="${escapeAttr(metaCsp)}">`,
  );
  writeFileSync(file, html, "utf8");

  const fullCsp = buildCsp({
    connectSources,
    reportUri,
    strategy: "hashes",
    target: "header",
    scriptHashes: uniqueHashes,
    dev: false,
  });
  headerLines.push(routeOf(file));
  headerLines.push(`  ${cspHeaderName}: ${fullCsp}`);
  headerLines.push(`  Content-Security-Policy-Report-Only: require-trusted-types-for 'script'; trusted-types default nextjs#bundler`);
  for (const h of baseHeaders) {
    headerLines.push(`  ${h.key}: ${h.value}`);
  }
  headerLines.push("");
}

writeFileSync(path.join(outDir, "_headers"), headerLines.join("\n"), "utf8");
