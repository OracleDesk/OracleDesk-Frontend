/**
 * Token-free, versioned (v1) cross-tab synchronization for wallet and session state.
 * Uses BroadcastChannel("oracledesk-sync-v1") with localStorage("oracledesk_sync") fallback.
 */

import { NETWORK_PASSPHRASE } from "@/lib/stellar/config";
import { StrKey } from "@stellar/stellar-sdk";
import { countDroppedSyncMessage } from "@/lib/diagnostics/sync-diagnostics";
import { getStoredSessionId, getStoredSessionWallet } from "./client";

export const SYNC_CHANNEL_NAME = "oracledesk-sync-v1";
export const SYNC_STORAGE_KEY = "oracledesk_sync";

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

let tabOrigin: string | null = null;
let currentEpoch = 0;
const lastEpochByOrigin = new Map<string, number>();
const seenMessageKeys = new Set<string>();

function getOrigin(): string {
  tabOrigin ??= crypto.randomUUID();
  return tabOrigin;
}

export function parseSyncMessage(value: unknown): SyncMessageV1 | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) { countDroppedSyncMessage("schema"); return null; }
  const msg = value as Record<string, unknown>;
  const allowed = new Set(["v", "type", "network", "address", "sessionId", "epoch", "origin", "at"]);
  for (const k of Object.keys(msg)) if (!allowed.has(k)) { countDroppedSyncMessage("schema"); return null; }
  if (msg.v !== 1) { countDroppedSyncMessage("schema"); return null; }
  if (typeof msg.type !== "string" || !VALID_TYPES.has(msg.type)) { countDroppedSyncMessage("schema"); return null; }
  if (msg.network !== NETWORK_PASSPHRASE) { countDroppedSyncMessage("network"); return null; }
  if (!(msg.address === null || (typeof msg.address === "string" && (StrKey.isValidEd25519PublicKey(msg.address) || StrKey.isValidContract(msg.address))))) { countDroppedSyncMessage("schema"); return null; }
  if (!(msg.sessionId === null || (typeof msg.sessionId === "string" && UUID_RE.test(msg.sessionId)))) { countDroppedSyncMessage("schema"); return null; }
  if (typeof msg.epoch !== "number" || !Number.isInteger(msg.epoch)) { countDroppedSyncMessage("schema"); return null; }
  if (typeof msg.origin !== "string" || !UUID_RE.test(msg.origin)) { countDroppedSyncMessage("schema"); return null; }
  if (typeof msg.at !== "number" || !Number.isFinite(msg.at)) { countDroppedSyncMessage("schema"); return null; }
  return msg as SyncMessageV1;
}

export function _resetSyncBusForTest() {
  tabOrigin = null;
  currentEpoch = 0;
  lastEpochByOrigin.clear();
  seenMessageKeys.clear();
}

export function publishSync(
  type: SyncMessageV1["type"],
  address: string | null = getStoredSessionWallet(),
): SyncMessageV1 {
  currentEpoch = Math.max(currentEpoch + 1, Date.now());
  const msg: SyncMessageV1 = {
    v: 1,
    type,
    network: NETWORK_PASSPHRASE,
    address,
    sessionId: getStoredSessionId(),
    epoch: currentEpoch,
    origin: getOrigin(),
    at: Date.now(),
  };

  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      channel.postMessage(msg);
      channel.close();
    } catch {
      // BroadcastChannel unavailable; fall through to storage fallback
    }
  }
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(SYNC_STORAGE_KEY, JSON.stringify(msg));
    } catch {
      // Ignore storage quota / private mode errors
    }
  }
  return msg;
}

export function subscribeSync(onMessage: (msg: SyncMessageV1) => void): () => void {
  const handleRaw = (raw: unknown) => {
    const msg = parseSyncMessage(raw);
    if (!msg) return;
    if (msg.origin === getOrigin()) {
      countDroppedSyncMessage("self");
      return;
    }
    const prevEpoch = lastEpochByOrigin.get(msg.origin) ?? -1;
    if (msg.epoch < prevEpoch) {
      countDroppedSyncMessage("epoch");
      return;
    }
    const dedupKey = `${msg.origin}:${msg.epoch}:${msg.at}`;
    if (seenMessageKeys.has(dedupKey)) return;
    seenMessageKeys.add(dedupKey);
    lastEpochByOrigin.set(msg.origin, msg.epoch);

    if (msg.type === "session-changed") {
      const storedWallet = getStoredSessionWallet();
      if (!storedWallet || msg.address !== storedWallet) {
        countDroppedSyncMessage("schema");
        return;
      }
    }
    onMessage(msg);
  };

  const cleanups: Array<() => void> = [];
  if (typeof BroadcastChannel !== "undefined") {
    try {
      const channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
      const onChannelMessage = (event: MessageEvent) => handleRaw(event.data);
      channel.addEventListener("message", onChannelMessage);
      cleanups.push(() => {
        channel.removeEventListener("message", onChannelMessage);
        channel.close();
      });
    } catch {
      // Ignore BroadcastChannel errors
    }
  }

  if (typeof window !== "undefined") {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== SYNC_STORAGE_KEY || !event.newValue) return;
      try {
        handleRaw(JSON.parse(event.newValue));
      } catch {
        countDroppedSyncMessage("schema");
      }
    };
    window.addEventListener("storage", onStorage);
    cleanups.push(() => window.removeEventListener("storage", onStorage));
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
