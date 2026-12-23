/**
 * Content-Security-Policy builder. Pure: the same function runs in
 * `next.config.ts` at build time and in unit tests. Connect sources come from
 * the shared validated configuration origin builder.
 */

import { WALLET_POPUP_ORIGINS } from "./connect-origins.mjs";

export interface CspInputs {
  connectSources: string[];
  /** Per-request nonce, when a nonce-based policy is used. */
  nonce?: string;
  /** SHA-256 hashes for inline bootstrap scripts (static strategy). */
  scriptHashes?: string[];
  /** Report collector; omitted when empty. */
  reportUri?: string;
  /** Script policy strategy: `"hashes"` omits `'strict-dynamic'` for static exports. */
  strategy?: "hashes" | "nonce";
  /** Output target: `"meta"` strips directives ignored in `<meta>` tags. */
  target?: "header" | "meta";
  dev: boolean;
}

const META_IGNORED = new Set(["frame-ancestors", "report-uri", "report-to", "sandbox"]);

export { originOf, socketOriginOf, WALLET_CONNECT_ORIGINS } from "./connect-origins.mjs";
export const WALLET_FRAME_ORIGINS = [...WALLET_POPUP_ORIGINS];

export function securityHeaderSet(opts: { dev: boolean; reportUri?: string }): Array<{ key: string; value: string }> {
  const headers: Array<{ key: string; value: string }> = [
    { key: "X-Frame-Options", value: "DENY" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
    { key: "X-Content-Type-Options", value: "nosniff" },
  ];
  if (!opts.dev) {
    headers.push({ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" });
  }
  if (opts.reportUri) {
    headers.push({ key: "Reporting-Endpoints", value: `csp-endpoint="${opts.reportUri}"` });
  }
  return headers;
}

export function buildCsp(inputs: CspInputs): string {
  const script = ["'self'"];
  if (inputs.strategy !== "hashes") script.push("'strict-dynamic'");
  if (inputs.nonce) script.push(`'nonce-${inputs.nonce}'`);
  for (const h of inputs.scriptHashes ?? []) {
    script.push(h.startsWith("'") ? h : `'${h}'`);
  }
  // Turbopack's dev HMR needs eval; production never gets it.
  if (inputs.dev) script.push("'unsafe-eval'");

  const style = ["'self'"];
  if (inputs.nonce) style.push(`'nonce-${inputs.nonce}'`);
  // React style props (style-src-attr) and twind's runtime injection need
  // inline styles; script-src stays free of unsafe-inline.
  style.push("'unsafe-inline'");

  const directives: Array<[string, string[]]> = [
    ["default-src", ["'self'"]],
    ["script-src", script],
    ["style-src", style],
    ["style-src-attr", ["'unsafe-inline'"]],
    ["img-src", ["'self'", "data:", "blob:"]],
    ["font-src", ["'self'"]],
    ["connect-src", inputs.connectSources],
    ["frame-src", WALLET_FRAME_ORIGINS],
    ["frame-ancestors", ["'none'"]],
    ["base-uri", ["'none'"]],
    ["form-action", ["'self'"]],
    ["object-src", ["'none'"]],
  ];
  if (!inputs.dev) directives.push(["upgrade-insecure-requests", []]);
  if (inputs.reportUri) {
    directives.push(["report-uri", [inputs.reportUri]]);
    directives.push(["report-to", ["csp-endpoint"]]);
  }

  const emitted = inputs.target === "meta" ? directives.filter(([name]) => !META_IGNORED.has(name)) : directives;

  return emitted
    .map(([name, values]) => (values.length ? `${name} ${values.join(" ")}` : name))
    .join("; ");
}
