"use client";

import React, { createContext, useContext, useEffect, useRef, useState, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useWalletAddress } from "@/lib/contexts/WalletContext";
import { NETWORK_PASSPHRASE } from "./config";
import { rpcServer } from "./clients";
import { monitoringDetached } from "./tx-lifecycle";
import { ensureHeadroom, registerStore, sumKeyBytes } from "@/lib/storage/quota";
import {
  TRACKER_V2_PREFIX,
  TX_POLL_INTERVAL_MS,
  evaluateTxStatus,
  loadRecords,
  mergeRecords,
  saveRecords,
  stripUnsaved,
  trackerKey,
  tradeInvalidationKeys,
  isValidRecord,
  withTxPollClaim,
  type PersistFailureReason,
  type PersistResult,
  type TrackedKind,
  type TrackedTx,
} from "./tx-tracker-core";
import { TxToastContainer } from "@/components/ui/tx-toast";

export type { PersistFailureReason, PersistResult, TrackedKind, TrackedTx };

export interface TrackerApi {
  track: (tx: Omit<TrackedTx, "state" | "submittedAt">) => PersistResult;
  list: TrackedTx[];
  dismiss: (hash: string) => void;
  /** Resolves when the record for `hash` is confirmed, failed or expired; rejects if it isn't tracked. */
  waitFor: (hash: string, signal?: AbortSignal) => Promise<TrackedTx>;
  persistError: PersistFailureReason | null;
}

const TxTrackerContext = createContext<TrackerApi | null>(null);

export function useTxTracker(): TrackerApi {
  const ctx = useContext(TxTrackerContext);
  if (!ctx) {
    throw new Error("useTxTracker must be used within TransactionTrackerProvider");
  }
  return ctx;
}

export function TransactionTrackerProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const { address } = useWalletAddress();

  const [records, setRecords] = useState<TrackedTx[]>(() => {
    if (typeof window === "undefined" || !address) return [];
    try {
      return loadRecords(window.localStorage, NETWORK_PASSPHRASE, Date.now(), address);
    } catch {
      return [];
    }
  });

  const recordsRef = useRef<TrackedTx[]>(records);
  useEffect(() => {
    recordsRef.current = records;
  }, [records]);

  const addressRef = useRef<string | null>(address);
  const mountedRef = useRef(true);
  const persistFailures = useRef(new Set<string>());
  const [persistErrorState, setPersistErrorState] = useState<{
    holder: string | null;
    reason: PersistFailureReason;
  } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(
    () =>
      registerStore({
        id: "tx-tracker",
        cls: "evidence",
        estimateBytes: async () =>
          sumKeyBytes(typeof window !== "undefined" ? window.localStorage : null, TRACKER_V2_PREFIX),
      }),
    [],
  );

  useEffect(() => {
    addressRef.current = address;
    persistFailures.current.clear();
    if (typeof window === "undefined") return;
    /* eslint-disable react-hooks/set-state-in-effect -- reloads browser-only tracker records when wallet address changes */
    if (!address) {
      recordsRef.current = [];
      setRecords([]);
      return;
    }
    try {
      const loaded = loadRecords(window.localStorage, NETWORK_PASSPHRASE, Date.now(), address);
      recordsRef.current = loaded;
      setRecords(loaded);
    } catch {
      recordsRef.current = [];
      setRecords([]);
    }
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [address]);

  const channelRef = useRef<BroadcastChannel | null>(null);
  const pollWakeRef = useRef<(() => void) | null>(null);

  // Invalidate queries when a transaction finalises
  const invalidateFor = useCallback(
    (record: TrackedTx) => {
      if (record.kind === "usdc-transfer") {
        queryClient.invalidateQueries({ queryKey: ["stellar", "usdcBalance", record.holder] });
      } else if (record.marketId) {
        for (const key of tradeInvalidationKeys(record.marketId, record.holder)) {
          queryClient.invalidateQueries({ queryKey: key });
        }
      }
    },
    [queryClient],
  );

  const retrySave = useCallback((targetHolder: string) => {
    if (!mountedRef.current || typeof window === "undefined" || !targetHolder) return;
    const isCurrentHolder = targetHolder === addressRef.current;
    const mem = isCurrentHolder ? recordsRef.current : [];
    const fromStorage = loadRecords(window.localStorage, NETWORK_PASSPHRASE, Date.now(), targetHolder);
    const merged = mergeRecords(fromStorage, mem);
    const result = saveRecords(window.localStorage, NETWORK_PASSPHRASE, merged, targetHolder);
    if (!result.ok) return;

    for (const r of merged) {
      persistFailures.current.delete(r.hash.toLowerCase());
    }
    if (isCurrentHolder) {
      const clean = merged.map(stripUnsaved);
      recordsRef.current = clean;
      setRecords(clean);
    }
    if (persistFailures.current.size === 0) {
      setPersistErrorState(null);
    }
  }, []);

  // Sync to network- and holder-scoped localStorage (re-reading before writing so peer tabs never lose updates)
  const updateRecords = useCallback(
    (
      updater: (prev: TrackedTx[]) => TrackedTx[],
      targetHolder?: string | null,
      options?: { isDismiss?: boolean; dismissedHash?: string },
    ): PersistResult => {
      const holder = targetHolder !== undefined ? targetHolder : addressRef.current;
      const isCurrent = holder === addressRef.current || (!holder && !addressRef.current);
      const prev = isCurrent ? recordsRef.current : [];
      let fromStorage: TrackedTx[] = [];
      if (typeof window !== "undefined" && holder) {
        try {
          fromStorage = loadRecords(window.localStorage, NETWORK_PASSPHRASE, Date.now(), holder);
        } catch {
          fromStorage = [];
        }
      }
      const base = mergeRecords(fromStorage, prev);
      const next = updater(base);

      if (options?.dismissedHash) {
        persistFailures.current.delete(options.dismissedHash.toLowerCase());
      }

      const result: PersistResult =
        typeof window !== "undefined" && holder
          ? saveRecords(window.localStorage, NETWORK_PASSPHRASE, next, holder)
          : { ok: false, reason: "unavailable" };

      let nextForState = next;
      if (result.ok) {
        for (const r of next) {
          persistFailures.current.delete(r.hash.toLowerCase());
        }
        nextForState = next.map(stripUnsaved);
        if (persistFailures.current.size === 0) {
          setPersistErrorState(null);
        }
      } else if (!options?.isDismiss) {
        const storedByHash = new Map(fromStorage.map((r) => [r.hash.toLowerCase(), r]));
        nextForState = next.map((r) => {
          const hash = r.hash.toLowerCase();
          const stored = storedByHash.get(hash);
          const changedOrNew =
            !stored ||
            stored.state !== r.state ||
            stored.ledger !== r.ledger ||
            Boolean(r.unsaved) ||
            persistFailures.current.has(hash);
          if (!changedOrNew) return r;
          persistFailures.current.add(hash);
          return r.unsaved ? r : { ...r, unsaved: true };
        });
        if (persistFailures.current.size > 0) {
          setPersistErrorState({ holder: addressRef.current, reason: result.reason });
        }
        if (holder) {
          void ensureHeadroom()
            .catch(() => null)
            .then(() => retrySave(holder));
        }
      }

      if (isCurrent) {
        recordsRef.current = nextForState;
        setRecords(nextForState);
      }
      return result;
    },
    [retrySave],
  );

  // BroadcastChannel + storage event setup for cross-tab sync and poller handoff
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorage = (event: StorageEvent) => {
      const holder = addressRef.current;
      if (!holder || event.key !== trackerKey(NETWORK_PASSPHRASE, holder)) return;
      try {
        const fresh = loadRecords(window.localStorage, NETWORK_PASSPHRASE, Date.now(), holder);
        const unsaved = recordsRef.current.filter((r) => r.unsaved);
        const merged = unsaved.length > 0 ? mergeRecords(fresh, unsaved) : fresh;
        recordsRef.current = merged;
        setRecords(merged);
      } catch {
        // ignore storage error
      }
    };
    window.addEventListener("storage", handleStorage);

    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel("oracledesk-tx");
        channelRef.current = channel;

        channel.onmessage = (event: MessageEvent) => {
          const data = event.data;
          if (!data || typeof data !== "object") return;

          if (data.type === "record_update" && isValidRecord(data.record, NETWORK_PASSPHRASE)) {
            if (data.record.holder !== addressRef.current) return;
            updateRecords((prev) => mergeRecords(prev, [data.record]), data.record.holder);
            if (data.record.state === "confirmed") {
              invalidateFor(data.record);
            }
          } else if (data.type === "record_dismiss" && data.hash) {
            if (data.holder && data.holder !== addressRef.current) return;
            updateRecords((prev) => prev.filter((r) => r.hash.toLowerCase() !== String(data.hash).toLowerCase()));
          } else if (data.type === "poller_released") {
            pollWakeRef.current?.();
          }
        };
      } catch {
        // BroadcastChannel unavailable
      }
    }

    return () => {
      window.removeEventListener("storage", handleStorage);
      channel?.close();
      channelRef.current = null;
    };
  }, [updateRecords, invalidateFor]);

  // Single-poller coordination loop for pending records (one poller per hash across tabs)
  useEffect(() => {
    let active = true;
    const activePollers = new Map<string, AbortController>();

    const abortAllPollers = () => {
      for (const [hash, controller] of activePollers.entries()) {
        controller.abort();
        activePollers.delete(hash);
        channelRef.current?.postMessage({ type: "poller_released", hash });
      }
    };

    const startPollerFor = (record: TrackedTx) => {
      const hash = record.hash.toLowerCase();
      if (!active || activePollers.has(hash)) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;

      const controller = new AbortController();
      activePollers.set(hash, controller);

      void withTxPollClaim(hash, controller.signal, async () => {
        const server = rpcServer();
        while (active && !controller.signal.aborted) {
          if (typeof document !== "undefined" && document.visibilityState === "hidden") {
            break;
          }
          const current = recordsRef.current.find((r) => r.hash.toLowerCase() === hash);
          if (!current || current.state !== "pending") break;

          try {
            const res = await server.getTransaction(current.hash);
            const updated = evaluateTxStatus(current, res);
            if (updated.state !== current.state || updated.ledger !== current.ledger) {
              updateRecords((prev) => mergeRecords(prev, [updated]), updated.holder);
              if (updated.state === "confirmed") {
                invalidateFor(updated);
              }
              channelRef.current?.postMessage({ type: "record_update", record: updated });
              if (updated.state !== "pending") break;
            }
          } catch {
            // RPC hiccup, retry on next interval
          }

          await new Promise<void>((resolve) => {
            if (controller.signal.aborted) {
              resolve();
              return;
            }
            const timer = setTimeout(resolve, TX_POLL_INTERVAL_MS);
            controller.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true },
            );
          });
        }
      }).finally(() => {
        if (activePollers.get(hash) === controller) {
          activePollers.delete(hash);
        }
        const stillPending = recordsRef.current.some(
          (r) => r.hash.toLowerCase() === hash && r.state === "pending",
        );
        if (stillPending) {
          channelRef.current?.postMessage({ type: "poller_released", hash });
        }
      });
    };

    const syncPollers = () => {
      if (!active) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        abortAllPollers();
        return;
      }
      const pending = recordsRef.current.filter((r) => r.state === "pending");
      const pendingHashes = new Set(pending.map((r) => r.hash.toLowerCase()));
      for (const [hash, controller] of activePollers.entries()) {
        if (!pendingHashes.has(hash)) {
          controller.abort();
          activePollers.delete(hash);
        }
      }
      for (const record of pending) {
        startPollerFor(record);
      }
    };

    pollWakeRef.current = syncPollers;

    const handleVisibilityChange = () => {
      syncPollers();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    // Periodic fallback check in case a poller tab crashed without broadcasting release
    const watchdog = setInterval(syncPollers, TX_POLL_INTERVAL_MS);
    syncPollers();

    return () => {
      active = false;
      pollWakeRef.current = null;
      clearInterval(watchdog);
      abortAllPollers();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [records, updateRecords, invalidateFor]);

  const track = useCallback(
    (tx: Omit<TrackedTx, "state" | "submittedAt">): PersistResult => {
      const newRecord: TrackedTx = {
        ...tx,
        hash: tx.hash.toLowerCase(),
        state: "pending",
        submittedAt: Date.now(),
      };
      const result = updateRecords((prev) => mergeRecords(prev, [newRecord]), newRecord.holder);
      channelRef.current?.postMessage({ type: "record_update", record: newRecord });
      return result;
    },
    [updateRecords],
  );

  const dismiss = useCallback(
    (hash: string) => {
      const lower = hash.toLowerCase();
      updateRecords(
        (prev) => prev.filter((r) => r.hash.toLowerCase() !== lower),
        undefined,
        { isDismiss: true, dismissedHash: lower },
      );
      channelRef.current?.postMessage({ type: "record_dismiss", hash: lower, holder: addressRef.current });
    },
    [updateRecords],
  );

  // Each waiter is O(n) in tracked records per change; there is at most one per unmounted write.
  const waitersRef = useRef(new Set<(list: TrackedTx[]) => void>());
  useEffect(() => {
    for (const check of waitersRef.current) check(records);
  }, [records]);

  const waitFor = useCallback(
    (hash: string, signal?: AbortSignal) =>
      new Promise<TrackedTx>((resolve, reject) => {
        const lower = hash.toLowerCase();
        const finish = () => {
          waitersRef.current.delete(check);
          signal?.removeEventListener("abort", onAbort);
        };
        const onAbort = () => {
          finish();
          reject(monitoringDetached());
        };
        const check = (list: TrackedTx[]) => {
          const record = list.find((r) => r.hash.toLowerCase() === lower);
          if (record?.state === "pending") return;
          finish();
          if (record) resolve(record);
          else reject(monitoringDetached());
        };
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort);
        waitersRef.current.add(check);
        check(recordsRef.current);
      }),
    [],
  );

  const persistError =
    persistErrorState && persistErrorState.holder === address ? persistErrorState.reason : null;

  const value: TrackerApi = {
    waitFor,
    track,
    list: records,
    dismiss,
    persistError,
  };

  return (
    <TxTrackerContext.Provider value={value}>
      {children}
      <TxToastContainer />
    </TxTrackerContext.Provider>
  );
}
