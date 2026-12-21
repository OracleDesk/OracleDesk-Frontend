import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUBLIC_PASSPHRASE, TESTNET_PASSPHRASE } from "@/lib/config/validate";
import { storageStatus, type HeadroomResult } from "@/lib/storage/quota";
import { TransactionTrackerProvider, useTxTracker, type PersistResult, type TrackerApi } from "../tx-tracker";
import { saveRecords, trackerKey, type TrackedTx } from "../tx-tracker-core";

const VALID_HOLDER = "GCM7WU3RADBCIKBLGPPAEYV5WHASWMEQX6BU524QR3QFWSE7BIWCXAIF";
const HASH_1 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const HASH_2 = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

const mocks = vi.hoisted(() => ({
  headroomImpl: null as null | (() => Promise<HeadroomResult>),
}));

vi.mock("@/lib/contexts/WalletContext", () => ({
  useWalletAddress: () => ({ address: VALID_HOLDER }),
}));

vi.mock("@/lib/stellar/clients", () => ({
  rpcServer: () => ({
    getTransaction: vi.fn().mockResolvedValue({ status: "NOT_FOUND", latestLedger: 1 }),
  }),
}));

vi.mock("@/lib/storage/quota", async (original) => {
  const actual = await original<typeof import("@/lib/storage/quota")>();
  return {
    ...actual,
    ensureHeadroom: (...args: Parameters<typeof actual.ensureHeadroom>) =>
      mocks.headroomImpl ? mocks.headroomImpl() : actual.ensureHeadroom(...args),
  };
});

function renderTracker() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let api!: TrackerApi;

  function Probe() {
    api = useTxTracker();
    return null;
  }

  const view = render(
    <QueryClientProvider client={client}>
      <TransactionTrackerProvider>
        <Probe />
      </TransactionTrackerProvider>
    </QueryClientProvider>,
  );

  return { view, getApi: () => api };
}

describe("TransactionTrackerProvider persistence", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    mocks.headroomImpl = null;
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps record visible, renders warning with hash, and returns ok: false on quota error, then clears after ensureHeadroom retry", async () => {
    let resolveHeadroom!: (value: HeadroomResult) => void;
    mocks.headroomImpl = () =>
      new Promise<HeadroomResult>((resolve) => {
        resolveHeadroom = resolve;
      });

    const setItemSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key) => {
      if (key === trackerKey(TESTNET_PASSPHRASE, VALID_HOLDER)) {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
    });

    const { getApi } = renderTracker();

    let result!: PersistResult;
    act(() => {
      result = getApi().track({
        hash: HASH_1,
        kind: "buy",
        holder: VALID_HOLDER,
        marketId: "1",
        outcome: "Yes",
        amounts: { collateralIn: "10000000" },
        networkPassphrase: TESTNET_PASSPHRASE,
      });
    });

    expect(result).toMatchObject({ ok: false, reason: "quota" });
    expect(getApi().list).toHaveLength(1);
    expect(getApi().list[0]).toMatchObject({ hash: HASH_1, unsaved: true });

    const warning = screen.getByRole("alert");
    expect(warning.textContent).toContain("This transaction couldn't be saved in your browser.");
    expect(warning.textContent).toContain(HASH_1);

    // Storage accepts writes again and ensureHeadroom resolves -> retry saves and warning clears
    setItemSpy.mockRestore();
    await act(async () => {
      resolveHeadroom({ freedBytes: 1024, headroom: 10 * 1024 * 1024 });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
    expect(getApi().list[0]?.unsaved).toBeUndefined();
    const persisted = JSON.parse(window.localStorage.getItem(trackerKey(TESTNET_PASSPHRASE, VALID_HOLDER))!);
    expect(persisted).toHaveLength(1);
    expect(persisted[0].hash).toBe(HASH_1);
    expect(persisted[0].unsaved).toBeUndefined();
  });

  it("ignores storage events for another network's key", async () => {
    const now = Date.now();
    const testnetTx: TrackedTx = {
      hash: HASH_1,
      kind: "buy",
      holder: VALID_HOLDER,
      marketId: "1",
      amounts: { collateralIn: "10000000" },
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: now,
      state: "pending",
    };
    const pubnetTx: TrackedTx = {
      hash: HASH_2,
      kind: "redeem",
      holder: VALID_HOLDER,
      marketId: "2",
      amounts: {},
      networkPassphrase: PUBLIC_PASSPHRASE,
      submittedAt: now,
      state: "confirmed",
    };

    saveRecords(window.localStorage, TESTNET_PASSPHRASE, [testnetTx], VALID_HOLDER);
    saveRecords(window.localStorage, PUBLIC_PASSPHRASE, [pubnetTx], VALID_HOLDER);

    const { getApi } = renderTracker();
    expect(getApi().list.map((r) => r.hash)).toEqual([HASH_1]);

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: trackerKey(PUBLIC_PASSPHRASE, VALID_HOLDER),
        }),
      );
    });

    expect(getApi().list.map((r) => r.hash)).toEqual([HASH_1]);
  });

  it("registers tx-tracker as an evidence store in storageStatus()", async () => {
    const tx: TrackedTx = {
      hash: HASH_1,
      kind: "buy",
      holder: VALID_HOLDER,
      amounts: { collateralIn: "10000000" },
      networkPassphrase: TESTNET_PASSPHRASE,
      submittedAt: Date.now(),
      state: "pending",
    };
    saveRecords(window.localStorage, TESTNET_PASSPHRASE, [tx], VALID_HOLDER);

    renderTracker();

    const status = await storageStatus();
    const entry = status.stores.find((s) => s.id === "tx-tracker");
    expect(entry).toBeDefined();
    expect(entry?.cls).toBe("evidence");
    expect(entry?.bytes).toBeGreaterThan(0);
  });
});
