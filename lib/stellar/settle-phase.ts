export type SettlePhase = "open" | "unfinalized" | "finalized" | "closed";

export interface SettleRecord {
  finalized: boolean;
  closed: boolean;
  deadlineLedger: number;
  winningOutcome: number | null;
}

export interface MarketLifecycle {
  phase: SettlePhase;
  urgent: boolean;
  forfeited: boolean;
}

export function settleLedgerKey(marketId: string): string {
  return `Settle:${marketId}`;
}

export function parseSettle(raw: unknown): SettleRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (
    typeof r.finalized !== "boolean" ||
    typeof r.closed !== "boolean" ||
    typeof r.deadlineLedger !== "number"
  ) {
    return null;
  }
  return {
    finalized: r.finalized,
    closed: r.closed,
    deadlineLedger: r.deadlineLedger,
    winningOutcome: typeof r.winningOutcome === "number" ? r.winningOutcome : null,
  };
}

export function lifecycleOf(
  settle: SettleRecord | null,
  currentLedger: number
): MarketLifecycle {
  if (!settle) {
    return { phase: "open", urgent: false, forfeited: false };
  }
  if (settle.closed) {
    return { phase: "closed", urgent: false, forfeited: true };
  }
  if (settle.finalized) {
    return { phase: "finalized", urgent: false, forfeited: false };
  }
  if (currentLedger >= settle.deadlineLedger) {
    return { phase: "unfinalized", urgent: true, forfeited: false };
  }
  return { phase: "open", urgent: false, forfeited: false };
}
