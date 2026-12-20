/**
 * @typedef {{
 *   apiUrl: string;
 *   rpcUrls: readonly string[];
 *   ipfsGateways: readonly string[];
 *   trustlessGateways: readonly string[];
 *   x402Url: string;
 *   tomlDomains: readonly string[];
 *   walletConnect: boolean;
 *   dev: boolean;
 * }} ConnectConfig
 */

export const WALLET_CONNECT_ORIGINS = [
  "https://relay.walletconnect.org",
  "wss://relay.walletconnect.org",
  "https://verify.walletconnect.org",
];

export const WALLET_POPUP_ORIGINS = [
  "https://albedo.link",
  "https://connect.trezor.io",
  "https://suite.trezor.io",
];

/** `https://host[:port]`, `ws(s)://host[:port]` or null for an empty/invalid value. */
export function originOf(url) {
  if (!url || !url.trim()) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Socket.io origin: same host/scheme as the API, with ws(s) instead of http(s). */
export function socketOriginOf(apiUrl) {
  const origin = originOf(apiUrl);
  if (!origin) return null;
  return origin.replace(/^http:/, "ws:").replace(/^https:/, "wss:");
}

/** @param {ConnectConfig} cfg */
export function connectOrigins(cfg) {
  const origins = new Set(["'self'"]);
  const add = (url) => {
    const origin = originOf(url);
    if (origin) origins.add(origin);
  };

  add(cfg.apiUrl);
  add(socketOriginOf(cfg.apiUrl));
  cfg.rpcUrls.forEach(add);
  cfg.ipfsGateways.forEach(add);
  cfg.trustlessGateways.forEach(add);
  add(cfg.x402Url);
  cfg.tomlDomains.forEach((domain) => add(`https://${domain}`));
  WALLET_POPUP_ORIGINS.forEach(add);
  if (cfg.walletConnect) WALLET_CONNECT_ORIGINS.forEach(add);
  if (cfg.dev) {
    origins.add("ws://localhost:*");
    origins.add("ws://127.0.0.1:*");
  }

  return [...origins].sort((a, b) => {
    if (a === b) return 0;
    if (a === "'self'") return -1;
    if (b === "'self'") return 1;
    return a < b ? -1 : 1;
  });
}
