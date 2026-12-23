import { rpc, xdr } from "@stellar/stellar-sdk";

export const DEFAULT_BASE_RESERVE = 5_000_000n;
const RESERVE_CACHE_MS = 5_000;

export interface AccountReserve {
  balance: bigint;
  minBalance: bigint;
  sellingLiabilities: bigint;
  spendable: bigint;
  deficit: bigint;
  subentries: number;
  sponsoring: number;
  sponsored: number;
}

export type BaseReserveSource = "header" | "default";
export interface BaseReserveResult {
  baseReserve: bigint;
  source: BaseReserveSource;
  ledger: number;
}

type HeaderLike = xdr.LedgerHeader | xdr.LedgerHeaderHistoryEntry | string | null | undefined;
type LedgerResponse = Awaited<ReturnType<rpc.Server["getLatestLedger"]>> & { headerXdr?: HeaderLike };

const reserveCache = new WeakMap<rpc.Server, { expiresAt: number; value: BaseReserveResult }>();

function fromBase64(value: string): xdr.LedgerHeader | null {
  try {
    return xdr.LedgerHeaderHistoryEntry.fromXDR(value, "base64").header();
  } catch {
    try {
      return xdr.LedgerHeader.fromXDR(value, "base64");
    } catch {
      return null;
    }
  }
}

export function decodeLedgerHeader(raw: HeaderLike): xdr.LedgerHeader | null {
  if (!raw) return null;
  if (raw instanceof xdr.LedgerHeader) return raw;
  if (raw instanceof xdr.LedgerHeaderHistoryEntry) return raw.header();
  if (typeof raw === "string") return fromBase64(raw);
  return null;
}

export async function readBaseReserve(server: rpc.Server): Promise<BaseReserveResult> {
  const cached = reserveCache.get(server);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const latest = (await server.getLatestLedger()) as LedgerResponse;
  const header = decodeLedgerHeader(latest.headerXdr);
  const value: BaseReserveResult = header && header.ledgerSeq() === latest.sequence
    ? { baseReserve: BigInt(header.baseReserve().toString()), source: "header", ledger: latest.sequence }
    : { baseReserve: DEFAULT_BASE_RESERVE, source: "default", ledger: latest.sequence };
  reserveCache.set(server, { expiresAt: Date.now() + RESERVE_CACHE_MS, value });
  return value;
}

export function decodeAccountEntry(response: unknown): xdr.AccountEntry | null {
  if (!response || typeof response !== "object") return null;
  const raw = response as { val?: unknown; xdr?: unknown };
  if (typeof raw.xdr === "string") {
    const entry = xdr.LedgerEntryData.fromXDR(raw.xdr, "base64");
    return entry.switch().name === "account" ? entry.account() : null;
  }
  if (raw.val instanceof xdr.LedgerEntryData) {
    return raw.val.switch().name === "account" ? raw.val.account() : null;
  }
  if (raw.val && typeof raw.val === "object" && "account" in raw.val && typeof raw.val.account === "function") {
    return (raw.val as xdr.LedgerEntryData).account();
  }
  return null;
}

export function accountReserve(entry: xdr.AccountEntry, baseReserve: bigint): AccountReserve {
  const balance = BigInt(entry.balance().toString());
  const subentries = BigInt(entry.numSubEntries());
  let sellingLiabilities = 0n;
  let sponsoring = 0n;
  let sponsored = 0n;

  const extension = entry.ext();
  if (extension.switch() === 1) {
    const v1 = extension.v1();
    sellingLiabilities = BigInt(v1.liabilities().selling().toString());
    const v1Extension = v1.ext();
    if (v1Extension.switch() === 2) {
      const v2 = v1Extension.v2();
      sponsoring = BigInt(v2.numSponsoring());
      sponsored = BigInt(v2.numSponsored());
    }
  } else if (extension.switch() !== 0) {
    throw new Error("Unsupported account entry extension.");
  }

  const rawSpendable = balance - (2n + subentries + sponsoring - sponsored) * baseReserve - sellingLiabilities;
  return {
    balance,
    minBalance: (2n + subentries + sponsoring - sponsored) * baseReserve,
    sellingLiabilities,
    spendable: rawSpendable > 0n ? rawSpendable : 0n,
    deficit: rawSpendable < 0n ? -rawSpendable : 0n,
    subentries: Number(subentries),
    sponsoring: Number(sponsoring),
    sponsored: Number(sponsored),
  };
}

export function spendableXlm(entry: xdr.AccountEntry, baseReserve: bigint): AccountReserve {
  return accountReserve(entry, baseReserve);
}

export function additionalReserveFor(
  change: { newSubentries: number; sponsoredBy?: string | null },
  baseReserve: bigint,
): bigint {
  return change.sponsoredBy ? 0n : BigInt(change.newSubentries) * baseReserve;
}