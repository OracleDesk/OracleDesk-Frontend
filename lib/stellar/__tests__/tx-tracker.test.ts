import { describe, expect, it } from "vitest";
import type { rpc } from "@stellar/stellar-sdk";
import { PUBLIC_PASSPHRASE, TESTNET_PASSPHRASE } from "@/lib/config/validate";
import {
  STORAGE_KEY,
  TRACKER_V2_PREFIX,
  clearRecords,
  evaluateTxStatus,
  fromRecord,
  isValidRecord,
  loadRecords,
  mergeRecords,
  saveRecords,
  storageKeyForHolder,
  toRecord,
  trackerKey,
  tradeInvalidationKeys,
  type TrackedTx,
} from "../tx-tracker-core";

class FakeStorage implements Storage {
  private store = new Map<string, string>();
  public onSetItem?: (key: string, value: string) => void;

  get length() {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.onSetItem?.(key, value);
    this.store.set(key, value);
  }
}

const VALID_HOLDER = "GCM7WU3RADBCIKBLGPPAEYV5WHASWMEQX6BU524QR3QFWSE7BIWCXAIF";
const VALID_HASH_1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const VALID_HASH_2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const VALID_HASH_3 = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

function makeRecord(overrides: Partial<TrackedTx> = {}): TrackedTx {
  return {
    hash: VALID_HASH_1,
    kind: "buy",
    holder: VALID_HOLDER,
    marketId: "1",
    outcome: "Yes",
    amounts: { collateralIn: "100000000" },
    networkPassphrase: TESTNET_PASSPHRASE,
    submittedAt: Date.now(),
    state: "pending",
    ...overrides,
  };
}

describe("tx-tracker pure functions", () => {
  it("round-trips bigint amounts through sessionStorage strings without precision loss", () => {
    const rawAmounts = {
      collateralIn: 100_000_000n,
      minSharesOut: 98_765_432n,
      largeValue: 999_999_999_999_999_999n,
      zero: 0n,
    };

    const serialized = toRecord(rawAmounts);
    expect(serialized).toEqual({
      collateralIn: "100000000",
      minSharesOut: "98765432",
      largeValue: "999999999999999999",
      zero: "0",
    });

    const restored = fromRecord(serialized);
    expect(restored).toEqual(rawAmounts);
  });

  it("drops records for a different network passphrase", () => {
    const now = Date.now();
    const wrongNetRecord = makeRecord({
      networkPassphrase: PUBLIC_PASSPHRASE,
      submittedAt: now,
    });

    expect(isValidRecord(wrongNetRecord, TESTNET_PASSPHRASE, now)).toBe(false);

    const storage = new FakeStorage();
    saveRecords(storage, TESTNET_PASSPHRASE, [wrongNetRecord], VALID_HOLDER);
    const loaded = loadRecords(storage, TESTNET_PASSPHRASE, now, VALID_HOLDER);
    expect(loaded.length).toBe(0);
  });

  it("drops malformed and stale records", () => {
    const now = Date.now();
    const staleTime = now - 25 * 60 * 60 * 1000; // 25 hours old

    const staleRecord: TrackedTx = {
      hash: VALID_HASH_1,
      kind: "buy",
      holder: VALID_HOLDER,
      amounts: { collateralIn: "100" },
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: staleTime,
      state: "pending",
    };
    expect(isValidRecord(staleRecord, TESTNET_PASSPHRASE, now)).toBe(false);

    // Malformed records
    expect(isValidRecord({ hash: "not-a-hex" }, TESTNET_PASSPHRASE, now)).toBe(false);
    expect(isValidRecord({ hash: VALID_HASH_1, kind: "unknown" }, TESTNET_PASSPHRASE, now)).toBe(false);
    expect(isValidRecord({ hash: VALID_HASH_1, kind: "buy", holder: "short" }, TESTNET_PASSPHRASE, now)).toBe(false);
    expect(isValidRecord(null, TESTNET_PASSPHRASE, now)).toBe(false);
  });

  it("merges records from two writers by hash without blind overwrite", () => {
    const now = Date.now();
    const writer1: TrackedTx[] = [
      {
        hash: VALID_HASH_1,
        kind: "buy",
        holder: VALID_HOLDER,
        marketId: "1",
        amounts: { collateralIn: "100" },
        networkPassphrase: TESTNET_PASSPHRASE,
        submittedAt: now - 1000,
        state: "pending",
      },
    ];

    const writer2: TrackedTx[] = [
      {
        hash: VALID_HASH_1,
        kind: "buy",
        holder: VALID_HOLDER,
        marketId: "1",
        amounts: { collateralIn: "100" },
        networkPassphrase: TESTNET_PASSPHRASE,
        submittedAt: now - 1000,
        state: "confirmed",
        ledger: 500,
      },
      {
        hash: VALID_HASH_2,
        kind: "usdc-transfer",
        holder: VALID_HOLDER,
        amounts: { amount: "5000000" },
        networkPassphrase: TESTNET_PASSPHRASE,
        submittedAt: now,
        state: "pending",
      },
    ];

    const merged = mergeRecords(writer1, writer2);
    expect(merged.length).toBe(2);

    const tx1 = merged.find((r) => r.hash === VALID_HASH_1);
    expect(tx1?.state).toBe("confirmed");
    expect(tx1?.ledger).toBe(500);

    const tx2 = merged.find((r) => r.hash === VALID_HASH_2);
    expect(tx2?.state).toBe("pending");
  });

  it("marks NOT_FOUND past time bound as expired with mayNotHaveBeenSent flag", () => {
    const record: TrackedTx = {
      hash: VALID_HASH_1,
      kind: "buy",
      holder: VALID_HOLDER,
      marketId: "1",
      amounts: { collateralIn: "100" },
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: Date.now(),
      state: "pending",
      maxTime: 1000,
    };

    const notExpiredRes = {
      status: "NOT_FOUND",
      latestLedger: 10,
      latestLedgerCloseTime: 999,
    } as rpc.Api.GetTransactionResponse;
    const stillPending = evaluateTxStatus(record, notExpiredRes);
    expect(stillPending.state).toBe("pending");

    const expiredRes = {
      status: "NOT_FOUND",
      latestLedger: 15,
      latestLedgerCloseTime: 1005,
    } as rpc.Api.GetTransactionResponse;
    const expired = evaluateTxStatus(record, expiredRes);
    expect(expired.state).toBe("expired");
    expect(expired.mayNotHaveBeenSent).toBe(true);
  });

  it("computes the same invalidation keys as useInvalidateAfterTrade", () => {
    const marketId = "42";
    const holder = VALID_HOLDER;

    const keys = tradeInvalidationKeys(marketId, holder);
    expect(keys).toEqual([
      ["stellar", "market", "42"],
      ["stellar", "markets"],
      ["stellar", "position", "42", holder],
      ["stellar", "usdcBalance", holder],
      ["stellar", "equity", holder],
    ]);
  });

  it("scopes trackerKey by network passphrase and holder", () => {
    const testnetKey = trackerKey(TESTNET_PASSPHRASE, VALID_HOLDER);
    const pubnetKey = trackerKey(PUBLIC_PASSPHRASE, VALID_HOLDER);

    expect(testnetKey).toMatch(new RegExp(`^${TRACKER_V2_PREFIX}[a-f0-9]{16}:${VALID_HOLDER}$`));
    expect(pubnetKey).toMatch(new RegExp(`^${TRACKER_V2_PREFIX}[a-f0-9]{16}:${VALID_HOLDER}$`));
    expect(testnetKey).not.toBe(pubnetKey);
  });

  it("saving on testnet does not modify the pubnet key's value", () => {
    const now = Date.now();
    const storage = new FakeStorage();
    const pubnetTx = makeRecord({
      hash: VALID_HASH_1,
      kind: "redeem",
      networkPassphrase: PUBLIC_PASSPHRASE,
      submittedAt: now,
    });
    const testnetTx = makeRecord({
      hash: VALID_HASH_2,
      kind: "buy",
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: now,
    });

    expect(saveRecords(storage, PUBLIC_PASSPHRASE, [pubnetTx], VALID_HOLDER)).toEqual({ ok: true });
    const pubnetBefore = storage.getItem(trackerKey(PUBLIC_PASSPHRASE, VALID_HOLDER));

    expect(saveRecords(storage, TESTNET_PASSPHRASE, [testnetTx], VALID_HOLDER)).toEqual({ ok: true });
    expect(storage.getItem(trackerKey(PUBLIC_PASSPHRASE, VALID_HOLDER))).toBe(pubnetBefore);

    expect(loadRecords(storage, PUBLIC_PASSPHRASE, now, VALID_HOLDER)).toHaveLength(1);
    expect(loadRecords(storage, TESTNET_PASSPHRASE, now, VALID_HOLDER)).toHaveLength(1);

    clearRecords(storage, TESTNET_PASSPHRASE, VALID_HOLDER);
    expect(loadRecords(storage, TESTNET_PASSPHRASE, now, VALID_HOLDER)).toHaveLength(0);
    expect(loadRecords(storage, PUBLIC_PASSPHRASE, now, VALID_HOLDER)).toHaveLength(1);
  });

  it("migrates legacy v1 records into per-network v2 keys and deletes the legacy key", () => {
    const now = Date.now();
    const storage = new FakeStorage();
    const testnetTx = makeRecord({ hash: VALID_HASH_1, networkPassphrase: TESTNET_PASSPHRASE, submittedAt: now });
    const pubnetTx = makeRecord({ hash: VALID_HASH_2, kind: "redeem", networkPassphrase: PUBLIC_PASSPHRASE, submittedAt: now });
    storage.setItem(storageKeyForHolder(VALID_HOLDER), JSON.stringify([testnetTx, pubnetTx]));
    storage.setItem(STORAGE_KEY, JSON.stringify([testnetTx]));

    const loadedTestnet = loadRecords(storage, TESTNET_PASSPHRASE, now, VALID_HOLDER);
    expect(loadedTestnet.map((r) => r.hash)).toEqual([VALID_HASH_1]);
    expect(storage.getItem(storageKeyForHolder(VALID_HOLDER))).toBeNull();
    expect(storage.getItem(STORAGE_KEY)).toBeNull();

    const loadedPubnet = loadRecords(storage, PUBLIC_PASSPHRASE, now, VALID_HOLDER);
    expect(loadedPubnet.map((r) => r.hash)).toEqual([VALID_HASH_2]);
  });

  it("merges legacy records with existing v2 records by hash without losing final state", () => {
    const now = Date.now();
    const storage = new FakeStorage();
    const v2Existing = makeRecord({
      hash: VALID_HASH_1,
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: now - 1000,
      state: "confirmed",
      ledger: 900,
    });
    const legacyStalePending = makeRecord({
      hash: VALID_HASH_1,
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: now - 1000,
      state: "pending",
    });
    const legacyNew = makeRecord({
      hash: VALID_HASH_2,
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: now,
      state: "pending",
    });

    saveRecords(storage, TESTNET_PASSPHRASE, [v2Existing], VALID_HOLDER);
    storage.setItem(storageKeyForHolder(VALID_HOLDER), JSON.stringify([legacyStalePending, legacyNew]));

    const loaded = loadRecords(storage, TESTNET_PASSPHRASE, now, VALID_HOLDER);
    expect(loaded).toHaveLength(2);
    expect(loaded.find((r) => r.hash === VALID_HASH_1)).toMatchObject({ state: "confirmed", ledger: 900 });
    expect(loaded.find((r) => r.hash === VALID_HASH_2)).toMatchObject({ state: "pending" });
    expect(storage.getItem(storageKeyForHolder(VALID_HOLDER))).toBeNull();
  });

  it("keeps the legacy key on quota error during migration and retries on the next load", () => {
    const now = Date.now();
    const storage = new FakeStorage();
    const testnetTx = makeRecord({ hash: VALID_HASH_1, networkPassphrase: TESTNET_PASSPHRASE, submittedAt: now });
    const pubnetTx = makeRecord({ hash: VALID_HASH_2, networkPassphrase: PUBLIC_PASSPHRASE, submittedAt: now });
    const legacyKey = storageKeyForHolder(VALID_HOLDER);
    storage.setItem(legacyKey, JSON.stringify([testnetTx, pubnetTx]));

    const pubnetKey = trackerKey(PUBLIC_PASSPHRASE, VALID_HOLDER);
    storage.onSetItem = (key) => {
      if (key === pubnetKey) {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
    };

    // First load writes testnet, fails on pubnet, and keeps legacyKey
    expect(loadRecords(storage, TESTNET_PASSPHRASE, now, VALID_HOLDER)).toHaveLength(1);
    expect(storage.getItem(legacyKey)).not.toBeNull();
    expect(storage.getItem(pubnetKey)).toBeNull();

    // Once quota recovers, next load finishes migration and deletes legacyKey
    storage.onSetItem = undefined;
    expect(loadRecords(storage, PUBLIC_PASSPHRASE, now, VALID_HOLDER)).toHaveLength(1);
    expect(storage.getItem(legacyKey)).toBeNull();
  });

  it("returns typed PersistResult errors for QuotaExceededError, unavailable, and falsy holder", () => {
    const storage = new FakeStorage();
    const tx = makeRecord({ unsaved: true });

    storage.onSetItem = () => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    };
    expect(saveRecords(storage, TESTNET_PASSPHRASE, [tx], VALID_HOLDER)).toMatchObject({
      ok: false,
      reason: "quota",
    });

    storage.onSetItem = () => {
      throw new Error("SecurityError");
    };
    expect(saveRecords(storage, TESTNET_PASSPHRASE, [tx], VALID_HOLDER)).toMatchObject({
      ok: false,
      reason: "unavailable",
    });

    storage.onSetItem = undefined;
    expect(saveRecords(storage, TESTNET_PASSPHRASE, [tx], "")).toEqual({ ok: false, reason: "unavailable" });
    expect(saveRecords(storage, TESTNET_PASSPHRASE, [tx], null)).toEqual({ ok: false, reason: "unavailable" });
    expect(saveRecords(null, TESTNET_PASSPHRASE, [tx], VALID_HOLDER)).toEqual({ ok: false, reason: "unavailable" });
    expect(storage.getItem(STORAGE_KEY)).toBeNull();
    expect(storage.length).toBe(0);

    // Successful save strips in-memory-only `unsaved` flag
    expect(saveRecords(storage, TESTNET_PASSPHRASE, [tx], VALID_HOLDER)).toEqual({ ok: true });
    const raw = JSON.parse(storage.getItem(trackerKey(TESTNET_PASSPHRASE, VALID_HOLDER))!);
    expect(raw[0].unsaved).toBeUndefined();
  });

  it("does not migrate legacy records older than 24 hours", () => {
    const now = Date.now();
    const storage = new FakeStorage();
    const expiredTx = makeRecord({
      hash: VALID_HASH_1,
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: now - 25 * 60 * 60 * 1000,
    });
    const freshTx = makeRecord({
      hash: VALID_HASH_3,
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: now - 1000,
    });
    const legacyKey = storageKeyForHolder(VALID_HOLDER);
    storage.setItem(legacyKey, JSON.stringify([expiredTx, freshTx]));

    const loaded = loadRecords(storage, TESTNET_PASSPHRASE, now, VALID_HOLDER);
    expect(loaded.map((r) => r.hash)).toEqual([VALID_HASH_3]);
    expect(storage.getItem(legacyKey)).toBeNull();
  });
});
