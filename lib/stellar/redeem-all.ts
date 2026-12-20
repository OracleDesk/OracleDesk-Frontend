import type { rpc } from "@stellar/stellar-sdk";
import { rpcServer } from "./clients";
import { settleValue, type Settlement } from "./generated/fpmm";
import type { Market, Position } from "./generated/market-core";
import { getIndex } from "./wallet-market-index";
import type { EntryTtl } from "./ttl";
import { sha256HexOf } from "./sha256";
import {
  chunks,
  isMarket,
  isPosition,
  marketLedgerKey,
  positionLedgerKey,
  readUdt,
  settlementOf,
  LEDGER_ENTRY_CHUNK_SIZE,
} from "./ledger-entries";

// Shared with the "my positions" scan (lib/stellar/my-positions.ts). The
// re-exports keep this module's public surface unchanged for existing callers.
export { marketLedgerKey, positionLedgerKey, LEDGER_ENTRY_CHUNK_SIZE } from "./ledger-entries";

export const REDEEM_ALL_STORAGE_KEY = "oracledesk_redeem_all:";
export const REDEEM_ALL_V2_PREFIX = "oracledesk_redeem_all:v2:";
export const MAX_REDEEM_SCAN_MARKETS = 20_000n;

export interface Redeemable {
  marketId: bigint;
  settlement: Settlement;
  yes: bigint;
  no: bigint;
  expectedPayout: bigint;
  archived: boolean;
  ttl?: { position: EntryTtl; market: EntryTtl };
}

export interface RedeemDiscovery {
  redeemables: Redeemable[];
  scannedMarkets: bigint;
  totalMarkets: bigint;
  scanLimited: boolean;
}

export type ItemState =
  | { s: "queued" }
  | { s: "signing" }
  | { s: "submitting"; hash?: string }
  | { s: "redeemed"; payout: bigint; hash: string | null; note?: string }
  | { s: "skipped" }
  | { s: "failed"; error: string };

export interface RedeemScope {
  networkPassphrase: string;
  marketCore: string;
  holder: string;
}

export interface RedeemAllResume extends RedeemScope {
  v: 2;
  ids: string[];
  states: Record<string, ItemState>;
}

export type ResumeLoad =
  | { status: "none" }
  | { status: "ok"; resume: RedeemAllResume }
  | { status: "mismatch"; stored: Pick<RedeemAllResume, "networkPassphrase" | "marketCore"> }
  | { status: "legacy"; notices: Array<{ id: string; hash?: string; error: string }> };

function isItemState(value: unknown): value is ItemState {
  if (!value || typeof value !== "object" || !("s" in value)) return false;
  const state = value as Record<string, unknown>;
  if (state.s === "queued" || state.s === "signing" || state.s === "skipped") return true;
  if (state.s === "submitting") return state.hash === undefined || typeof state.hash === "string";
  if (state.s === "redeemed") {
    return typeof state.payout === "bigint" && (state.hash === null || typeof state.hash === "string");
  }
  return state.s === "failed" && typeof state.error === "string";
}

export function redeemAllKey(s: RedeemScope): string {
  return `${REDEEM_ALL_V2_PREFIX}${sha256HexOf([new TextEncoder().encode(s.networkPassphrase)]).slice(0, 16)}:${s.marketCore}:${s.holder}`;
}

export async function discoverRedeemable(
  holder: string,
  totalMarkets: bigint,
  server: rpc.Server = rpcServer(),
): Promise<RedeemDiscovery> {
  const scannedMarkets = totalMarkets > MAX_REDEEM_SCAN_MARKETS ? MAX_REDEEM_SCAN_MARKETS : totalMarkets;
  const startId = totalMarkets - scannedMarkets;
  const index = await getIndex(holder).catch(() => null);
  const ids =
    index && index.marketIds.length > 0
      ? index.marketIds.map(BigInt)
      : Array.from({ length: Number(scannedMarkets) }, (_, i) => startId + BigInt(i));
  const positionKeys = ids.map((id) => ({ id, key: positionLedgerKey(id, holder) }));
  const positions = new Map<string, { id: bigint; position: Position; liveUntilLedgerSeq?: number }>();

  for (const positionChunk of chunks(positionKeys, LEDGER_ENTRY_CHUNK_SIZE)) {
    const response = await server.getLedgerEntries(...positionChunk.map(({ key }) => key));
    const idByKey = new Map(positionChunk.map(({ id, key }) => [key.toXDR("base64"), id]));
    for (const entry of response.entries) {
      const id = idByKey.get(entry.key.toXDR("base64"));
      if (id === undefined || id < 0n) continue;
      const position = readUdt<unknown>("Position", entry.val.contractData().val());
      if (!isPosition(position) || (position.yes === 0n && position.no === 0n)) continue;
      positions.set(entry.key.toXDR("base64"), { id, position, liveUntilLedgerSeq: entry.liveUntilLedgerSeq });
    }
  }

  const candidatePositions = [...positions.values()];
  const marketKeys = candidatePositions.map((entry) => marketLedgerKey(entry.id));
  const markets = new Map<string, { market: Market; liveUntilLedgerSeq?: number }>();
  let latestLedger = 0;
  for (const keyChunk of chunks(marketKeys, LEDGER_ENTRY_CHUNK_SIZE)) {
    const response = await server.getLedgerEntries(...keyChunk);
    latestLedger = Math.max(latestLedger, response.latestLedger);
    for (const entry of response.entries) {
      const key = entry.key.toXDR("base64");
      const market = readUdt<unknown>("Market", entry.val.contractData().val());
      if (isMarket(market)) markets.set(key, { market, liveUntilLedgerSeq: entry.liveUntilLedgerSeq });
    }
  }

  const redeemables: Redeemable[] = [];
  for (const item of candidatePositions) {
    const marketEntry = markets.get(marketLedgerKey(item.id).toXDR("base64"));
    if (!marketEntry) continue;
    const settlement = settlementOf(marketEntry.market.status);
    if (!settlement) continue;
    const archived =
      (item.liveUntilLedgerSeq !== undefined && item.liveUntilLedgerSeq < latestLedger) ||
      (marketEntry.liveUntilLedgerSeq !== undefined && marketEntry.liveUntilLedgerSeq < latestLedger);
    redeemables.push({
      marketId: item.id,
      settlement,
      yes: item.position.yes,
      no: item.position.no,
      expectedPayout: settleValue(settlement, item.position.yes, item.position.no),
      archived,
      ttl: {
        position: {
          key: positionLedgerKey(item.id, holder),
          kind: "position" as const,
          marketId: item.id,
          liveUntil: item.liveUntilLedgerSeq ?? null,
          latestLedger,
        },
        market: {
          key: marketLedgerKey(item.id),
          kind: "market" as const,
          marketId: item.id,
          liveUntil: marketEntry.liveUntilLedgerSeq ?? null,
          latestLedger,
        },
      },
    });
  }
  return { redeemables, scannedMarkets, totalMarkets, scanLimited: totalMarkets > scannedMarkets };
}

function parseResume(raw: string, scope: RedeemScope): RedeemAllResume {
  const parsed: unknown = JSON.parse(raw, (key, item: unknown) => {
    if (key === "payout" && typeof item === "string") return BigInt(item);
    return item;
  });
  if (!parsed || typeof parsed !== "object") throw new Error("Stored redemption progress is malformed.");
  const resume = parsed as Partial<RedeemAllResume>;
  if (
    resume.holder !== scope.holder ||
    resume.v !== 2 ||
    typeof resume.networkPassphrase !== "string" ||
    typeof resume.marketCore !== "string" ||
    !Array.isArray(resume.ids) ||
    !resume.ids.every((id) => typeof id === "string" && /^\d+$/.test(id)) ||
    !resume.states ||
    typeof resume.states !== "object" ||
    Array.isArray(resume.states) ||
    !resume.ids.every((id) => Object.hasOwn(resume.states as object, id)) ||
    !Object.entries(resume.states).every(([id, state]) => /^\d+$/.test(id) && isItemState(state))
  ) {
    throw new Error("Stored redemption progress does not match this wallet.");
  }
  return resume as RedeemAllResume;
}

/** Legacy unscoped records: surface failed/submitting hashes as notices only. */
function legacyNotices(raw: string): Array<{ id: string; hash?: string; error: string }> {
  const parsed: unknown = JSON.parse(raw, (key, item: unknown) => {
    if (key === "payout" && typeof item === "string") return BigInt(item);
    return item;
  });
  if (!parsed || typeof parsed !== "object") return [];
  const resume = parsed as Partial<RedeemAllResume>;
  const states = resume.states;
  if (!states || typeof states !== "object" || Array.isArray(states)) return [];
  const notices: Array<{ id: string; hash?: string; error: string }> = [];
  for (const [id, state] of Object.entries(states)) {
    if (!isItemState(state)) continue;
    if (state.s === "failed") {
      notices.push({ id, error: state.error });
    } else if (state.s === "submitting" && state.hash) {
      notices.push({
        id,
        hash: state.hash,
        error: `From an earlier session (contract unknown): transaction ${state.hash} may have been submitted. Verify it on Stellar.`,
      });
    }
  }
  return notices;
}

export function loadRedeemAllResume(scope: RedeemScope): ResumeLoad {
  if (typeof sessionStorage === "undefined") return { status: "none" };
  try {
    const legacyKey = `${REDEEM_ALL_STORAGE_KEY}${scope.holder}`;
    const legacy = sessionStorage.getItem(legacyKey);
    if (legacy !== null) {
      sessionStorage.removeItem(legacyKey);
      return { status: "legacy", notices: legacyNotices(legacy) };
    }
    const raw = sessionStorage.getItem(redeemAllKey(scope));
    if (!raw) return { status: "none" };
    const parsed = parseResume(raw, scope);
    if (
      parsed.networkPassphrase !== scope.networkPassphrase ||
      parsed.marketCore !== scope.marketCore ||
      parsed.holder !== scope.holder
    ) {
      return {
        status: "mismatch",
        stored: { networkPassphrase: parsed.networkPassphrase, marketCore: parsed.marketCore },
      };
    }
    return { status: "ok", resume: parsed };
  } catch (error) {
    throw new Error(`Could not restore redemption progress: ${String(error)}`);
  }
}

export function saveRedeemAllResume(value: RedeemAllResume): void {
  if (typeof sessionStorage === "undefined") return;
  try {
    sessionStorage.setItem(
      redeemAllKey(value),
      JSON.stringify(value, (key, item: unknown) => (key === "payout" && typeof item === "bigint" ? item.toString() : item)),
    );
  } catch (error) {
    throw new Error(`Could not save redemption progress: ${String(error)}`);
  }
}
