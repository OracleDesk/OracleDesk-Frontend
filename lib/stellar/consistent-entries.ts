export interface ConsistentEntry<T> {
  key: string;
  value: T | null;
  liveUntilLedgerSeq: number | null;
  readAtLedger: number;
  expired: boolean;
}

export interface SnapshotMeta {
  minLedger: number;
  maxLedger: number;
  regressed: boolean;
}

export interface ConsistentEntriesResult<T> {
  entries: ConsistentEntry<T>[];
  snapshot: SnapshotMeta;
}

export interface RawLedgerBatch<T> {
  latestLedger: number;
  entries: Array<{
    key: string;
    value: T | null;
    liveUntilLedgerSeq: number | null;
  }>;
}

export async function readEntriesAtLedger<T>(
  keys: readonly string[],
  fetchBatch: (batchKeys: readonly string[]) => Promise<RawLedgerBatch<T>>,
  chunkSize = 100
): Promise<ConsistentEntriesResult<T>> {
  const runOnce = async (): Promise<ConsistentEntriesResult<T>> => {
    const entries: ConsistentEntry<T>[] = [];
    let minLedger = Number.POSITIVE_INFINITY;
    let maxLedger = 0;
    let regressed = false;

    for (let i = 0; i < keys.length; i += chunkSize) {
      const slice = keys.slice(i, i + chunkSize);
      const batch = await fetchBatch(slice);
      if (maxLedger > 0 && batch.latestLedger < maxLedger) {
        regressed = true;
      }
      if (batch.latestLedger < minLedger) minLedger = batch.latestLedger;
      if (batch.latestLedger > maxLedger) maxLedger = batch.latestLedger;

      for (const item of batch.entries) {
        const expired =
          item.liveUntilLedgerSeq !== null &&
          item.liveUntilLedgerSeq < batch.latestLedger;
        entries.push({
          key: item.key,
          value: item.value,
          liveUntilLedgerSeq: item.liveUntilLedgerSeq,
          readAtLedger: batch.latestLedger,
          expired,
        });
      }
    }

    return {
      entries,
      snapshot: {
        minLedger: Number.isFinite(minLedger) ? minLedger : 0,
        maxLedger,
        regressed,
      },
    };
  };

  const first = await runOnce();
  if (first.snapshot.regressed) {
    return runOnce();
  }
  return first;
}
