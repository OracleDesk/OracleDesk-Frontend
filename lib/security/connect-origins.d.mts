export interface ConnectConfig {
  apiUrl: string;
  rpcUrls: readonly string[];
  ipfsGateways: readonly string[];
  trustlessGateways: readonly string[];
  x402Url: string;
  tomlDomains: readonly string[];
  walletConnect: boolean;
  dev: boolean;
}

export const WALLET_CONNECT_ORIGINS: readonly string[];
export const WALLET_POPUP_ORIGINS: readonly string[];
export function originOf(url: string): string | null;
export function socketOriginOf(apiUrl: string): string | null;
export function connectOrigins(cfg: ConnectConfig): string[];
