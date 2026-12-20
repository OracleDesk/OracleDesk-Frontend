"use client";

import { isStale } from "@/lib/stellar/health";
import { useNow } from "@/lib/health/useTicker";
import type { FreshnessState } from "@/lib/api/freshness";

export interface SourceTagProps {
  /** "chain" values are read from the contract; "backend" are estimates; "provisional" is real-time stream. */
  source: "chain" | "backend" | "provisional";
  /** Ledger the value was read at, when known. */
  ledger?: number | null;
  /** Client wall-clock ms when the value was read (e.g. React Query dataUpdatedAt or socket receivedAt). */
  readAt?: number;
  /** Age past which a chain value is flagged stale. Default 60 s. */
  staleAfterSec?: number;
  /** Indexer freshness classification for backend-sourced values (#489). */
  indexer?: FreshnessState;
}

function ageLabel(seconds: number): string {
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3_600) return `${Math.floor(seconds / 60)} m ago`;
  return `${Math.floor(seconds / 3_600)} h ago`;
}

/**
 * The single source-of-truth pill used everywhere a value can come from the
 * chain, backend, or provisional realtime price stream. It carries the ledger and age in its accessible text
 * and switches to a "stale" variant once the value is too old to trust.
 */
export function SourceTag({ source, ledger = null, readAt, staleAfterSec = 60, indexer }: SourceTagProps) {
  const now = useNow();
  const hasRead = typeof readAt === "number" && readAt > 0;
  const ageSec = hasRead ? Math.max(0, Math.round((now - (readAt as number)) / 1_000)) : null;
  const stale = hasRead && isStale(readAt, now, staleAfterSec);
  const chain = source === "chain";
  const provisional = source === "provisional";
  const indexerLagging = source === "backend" && indexer?.kind === "lagging";
  const indexerUnknown = source === "backend" && indexer?.kind === "unknown";

  const detail = [
    ledger !== null ? `at ledger ${ledger}` : null,
    ageSec !== null ? ageLabel(ageSec) : null,
  ]
    .filter(Boolean)
    .join(", ");

  const indexerLag = indexerLagging && typeof (indexer as { lagLedgers: number | null }).lagLedgers === "number"
    ? (indexer as { lagLedgers: number }).lagLedgers
    : null;

  const title = provisional
    ? `Provisional price from real-time stream; awaiting on-chain confirmation${detail ? `, ${detail}` : ""}`
    : chain
    ? `Read live from the market contract${detail ? `, ${detail}` : ""}`
    : indexerLagging
    ? `OracleDesk backend value; indexer is behind by ${indexerLag ?? "unknown"} ledgers`
    : indexerUnknown
    ? "OracleDesk backend value; indexer freshness unknown"
    : "OracleDesk backend estimate; may lag the chain";

  const palette = provisional
    ? "bg-amber-500/20 text-amber-700 dark:text-amber-400 border border-amber-500/40"
    : chain
    ? stale
      ? "bg-error-container text-on-error-container"
      : "bg-secondary-container text-on-secondary-container"
    : indexerLagging || indexerUnknown
    ? "bg-error-container text-on-error-container"
    : "bg-surface-container-highest text-on-surface-variant";

  const backendLabel = indexerLagging
    ? `backend · indexer ${indexerLag !== null ? `${indexerLag}L behind` : "behind"}`
    : indexerUnknown
    ? "backend · freshness unknown"
    : "backend";

  return (
    <span title={title} className={`ml-1 text-[9px] font-bold uppercase px-1 rounded ${palette}`}>
      {provisional
        ? `provisional${ledger ? ` · L${ledger}` : ""}`
        : stale
        ? `${source} · stale`
        : source === "backend"
        ? backendLabel
        : source}
      {detail && <span className="sr-only">{`, ${detail}`}</span>}
    </span>
  );
}
