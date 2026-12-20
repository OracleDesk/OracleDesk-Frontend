import type { WalletKitAdapter } from "../wallet-kit-adapter";
import { Keypair } from "@stellar/stellar-sdk";
import { NETWORK_PASSPHRASE } from "../config";

// Deterministic, checksum-valid G-address; the seed is public and holds nothing.
export const PERF_ADDRESS = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)).publicKey();

export async function loadPerfWalletKit(): Promise<WalletKitAdapter> {
  const refuse = async (): Promise<never> => {
    throw { code: -4, message: "perf wallet cannot sign" };
  };
  return {
    authModal: async () => ({ address: PERF_ADDRESS }),
    getAddress: async () => ({ address: PERF_ADDRESS }),
    getNetwork: async () => ({ networkPassphrase: NETWORK_PASSPHRASE }),
    signTransaction: refuse,
    signAuthEntry: refuse,
    disconnect: async () => {},
    onStateUpdated: () => () => {},
    onDisconnect: () => () => {},
    selectedModuleId: () => "perf",
  };
}
