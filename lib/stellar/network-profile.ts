import {
  FUTURENET_PASSPHRASE,
  PUBLIC_PASSPHRASE,
  TESTNET_PASSPHRASE,
} from "../config/validate";

export type NetworkKind = "testnet" | "pubnet" | "futurenet" | "custom";

export interface NetworkProfile {
  kind: NetworkKind;
  label: string;
  kitNetwork: string;
  storageId: string;
  x402Network: "stellar:testnet" | "stellar:pubnet" | null;
  walletConnectChain: "stellar:testnet" | "stellar:pubnet" | null;
  requiresIssuerVerification: boolean;
}

export function resolveNetworkProfile(passphrase: string): Readonly<NetworkProfile> {
  if (passphrase === TESTNET_PASSPHRASE) {
    return Object.freeze({
      kind: "testnet",
      label: "Stellar Testnet",
      kitNetwork: TESTNET_PASSPHRASE,
      storageId: "stellar:testnet",
      x402Network: "stellar:testnet",
      walletConnectChain: "stellar:testnet",
      requiresIssuerVerification: false,
    });
  }
  if (passphrase === PUBLIC_PASSPHRASE) {
    return Object.freeze({
      kind: "pubnet",
      label: "Stellar",
      kitNetwork: PUBLIC_PASSPHRASE,
      storageId: "stellar:pubnet",
      x402Network: "stellar:pubnet",
      walletConnectChain: "stellar:pubnet",
      requiresIssuerVerification: true,
    });
  }
  if (passphrase === FUTURENET_PASSPHRASE) {
    return Object.freeze({
      kind: "futurenet",
      label: "Stellar Futurenet",
      kitNetwork: FUTURENET_PASSPHRASE,
      storageId: "stellar:futurenet",
      x402Network: null,
      walletConnectChain: null,
      requiresIssuerVerification: false,
    });
  }
  return Object.freeze({
    kind: "custom",
    label: "Stellar Custom",
    kitNetwork: passphrase,
    storageId: `stellar:custom:${passphrase.slice(0, 16)}`,
    x402Network: null,
    walletConnectChain: null,
    requiresIssuerVerification: false,
  });
}
