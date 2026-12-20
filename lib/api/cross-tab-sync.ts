/**
 * Cross-tab synchronization for wallet and session state.
 * Uses BroadcastChannel for real-time sync and storage events as fallback.
 */

import { NETWORK_PASSPHRASE } from "@/lib/stellar/config";
import { StrKey } from "@stellar/stellar-sdk";
import { countDroppedSyncMessage } from "@/lib/diagnostics/sync-diagnostics";

export interface SyncMessage {
  type: "auth_session_changed" | "wallet_disconnected" | "wallet_changed" | "session-changed" | "session-cleared";
  address?: string | null;
  timestamp?: number;
  at?: number;
  v?: number;
  network?: string;
  sessionId?: string | null;
  epoch?: number;
  origin?: string;
}

export type SyncMessageV1 = {
  v: 1;
  type: "session-changed" | "session-cleared" | "wallet-changed" | "wallet-disconnected";
  network: string;
  address: string | null;
  sessionId: string | null;
  epoch: number;
  origin: string;
  at: number;
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_TYPES = new Set(["session-changed", "session-cleared", "wallet-changed", "wallet-disconnected"]);

export function parseSyncMessage(value: unknown): SyncMessageV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) { countDroppedSyncMessage('schema'); return null; }
  const msg = value as Record<string, unknown>;
  const allowed = new Set(["v", "type", "network", "address", "sessionId", "epoch", "origin", "at"]);
  for (const k of Object.keys(msg)) if (!allowed.has(k)) { countDroppedSyncMessage('schema'); return null; }
  if (msg.v !== 1) { countDroppedSyncMessage('schema'); return null; }
  if (typeof msg.type !== "string" || !VALID_TYPES.has(msg.type)) { countDroppedSyncMessage('schema'); return null; }
  if (msg.network !== NETWORK_PASSPHRASE) { countDroppedSyncMessage('schema'); return null; }
  if (!(msg.address === null || (typeof msg.address === "string" && (StrKey.isValidEd25519PublicKey(msg.address) || StrKey.isValidContract(msg.address))))) { countDroppedSyncMessage('schema'); return null; }
  if (!(msg.sessionId === null || (typeof msg.sessionId === "string" && UUID_RE.test(msg.sessionId)))) { countDroppedSyncMessage('schema'); return null; }
  if (typeof msg.epoch !== "number" || !Number.isInteger(msg.epoch)) { countDroppedSyncMessage('schema'); return null; }
  if (typeof msg.origin !== "string" || !UUID_RE.test(msg.origin)) { countDroppedSyncMessage('schema'); return null; }
  if (typeof msg.at !== "number" || !Number.isFinite(msg.at)) { countDroppedSyncMessage('schema'); return null; }
  return msg as SyncMessageV1;
}

export function _resetSyncBusForTest() {
  // no-op for compat
}

/**
 * Create a BroadcastChannel for cross-tab sync, with graceful fallback to storage events.
 */
export function createCrossTabSync(onMessage: (msg: SyncMessage) => void) {
  const unsubscribe: Array<() => void> = [];

  // Try to use BroadcastChannel (not supported in all browsers)
  let channel: BroadcastChannel | null = null;
  try {
    channel = new BroadcastChannel("oracledesk-wallet-sync");
    channel.addEventListener("message", (event) => {
      const data = event.data as SyncMessage & { token?: unknown };
      if (data && typeof data === "object" && "token" in data) {
        const { token: _token, ...rest } = data as SyncMessage & { token?: unknown };
        onMessage(rest as SyncMessage);
        return;
      }
      onMessage(data);
    });
    unsubscribe.push(() => {
      channel?.close();
    });
  } catch {
    // BroadcastChannel not available, fall back to storage events
  }

  // Fallback: listen for storage events from other tabs
  const handleStorageChange = (event: StorageEvent) => {
    if (event.key === "oracledesk_wallet") {
      onMessage({
        type: "wallet_changed",
        address: event.newValue,
        timestamp: Date.now(),
      });
    } else if (event.key === "oracledesk_session_id") {
      onMessage({
        type: "auth_session_changed",
        address: null,
        timestamp: Date.now(),
      });
    }
  };

  if (typeof window !== "undefined" && !channel) {
    window.addEventListener("storage", handleStorageChange);
    unsubscribe.push(() => {
      window.removeEventListener("storage", handleStorageChange);
    });
  }

  return {
    /**
     * Broadcast a message to other tabs.
     */
    broadcast(msg: SyncMessage) {
      if (channel) {
        channel.postMessage(msg);
      }
      // Storage events are automatic when localStorage changes
    },

    /**
     * Stop listening for sync messages.
     */
    unsubscribe: () => {
      unsubscribe.forEach((fn) => fn());
    },
  };
}

/**
 * Broadcast session change to other tabs.
 */
export function broadcastSessionChange(_token: string | null, address: string | null) {
  if (typeof window === "undefined") return;

  try {
    const channel = new BroadcastChannel("oracledesk-wallet-sync");
    channel.postMessage({
      type: "auth_session_changed",
      address,
      timestamp: Date.now(),
    } as SyncMessage);
    channel.close();
  } catch {
    // BroadcastChannel not available; storage events will handle it
  }
}

/**
 * Broadcast wallet disconnection to other tabs.
 */
export function broadcastWalletDisconnect() {
  if (typeof window === "undefined") return;

  try {
    const channel = new BroadcastChannel("oracledesk-wallet-sync");
    channel.postMessage({
      type: "wallet_disconnected",
      timestamp: Date.now(),
    } as SyncMessage);
    channel.close();
  } catch {
    // BroadcastChannel not available
  }
}
