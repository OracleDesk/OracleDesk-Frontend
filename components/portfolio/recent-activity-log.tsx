"use client";

import { useMemo } from "react";
import { useWalletAddress } from "@/lib/contexts/WalletContext";
import { useTxTracker, type TrackedTx } from "@/lib/stellar/tx-tracker";
import { formatUsdcDisplay } from "@/lib/format/money";

export interface ActivityLine {
  at: number;
  kind: TrackedTx["kind"];
  state: TrackedTx["state"];
  hash: string;
  marketId?: string;
  summary: string;
}

function describeTracked(r: TrackedTx): string {
  const amount =
    r.amounts.collateral || r.amounts.usdc || r.amounts.amount
      ? formatUsdcDisplay(BigInt(r.amounts.collateral ?? r.amounts.usdc ?? r.amounts.amount ?? "0"))
      : "";
  const kindLabel: Record<TrackedTx["kind"], string> = {
    buy: "Buy",
    sell: "Sell",
    redeem: "Redeem",
    "usdc-transfer": "Transfer",
  };
  const side = r.outcome ? ` ${r.outcome}` : "";
  const market = r.marketId ? ` on market #${r.marketId}` : "";
  const amountPart = amount ? ` ${amount}` : "";
  return `${kindLabel[r.kind]}${side}${amountPart}${market}`;
}

/** Keep only this holder's records, newest first, capped. */
export function toActivityLines(records: TrackedTx[], holder: string): ActivityLine[] {
  return records
    .filter((r) => r.holder === holder)
    .map((r) => ({
      at: r.submittedAt,
      kind: r.kind,
      state: r.state,
      hash: r.hash,
      marketId: r.marketId,
      summary: describeTracked(r),
    }))
    .sort((a, b) => b.at - a.at)
    .slice(0, 20);
}

const STATE_COLOR: Record<TrackedTx["state"], string> = {
  pending: "text-surface-variant",
  confirmed: "text-secondary",
  failed: "text-error",
  expired: "text-surface-variant",
};

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString("en-GB", { hour12: false });
}

export function RecentActivityLog() {
  const { address } = useWalletAddress();
  const tracker = useTxTracker();
  const lines = useMemo(
    () => (address ? toActivityLines(tracker.list, address) : []),
    [tracker.list, address],
  );

  return (
    <section className="lg:col-span-2 bg-on-background rounded shadow-lg overflow-hidden border border-outline">
      <div className="px-4 py-3 border-b border-outline/30 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-3 h-3 rounded-full bg-error"></div>
          <div className="w-3 h-3 rounded-full bg-secondary-fixed"></div>
          <div className="w-3 h-3 rounded-full bg-primary-fixed"></div>
          <span className="font-data-mono text-[11px] text-surface-variant ms-4 uppercase tracking-widest">
            Transaction & Performance Log
          </span>
        </div>
      </div>
      <div className="p-6 h-[400px] overflow-y-auto font-data-mono text-[12px] text-primary-fixed-dim leading-relaxed scrollbar-hide scroll-smooth">
        {lines.length === 0 ? (
          <div className="text-surface-dim opacity-70">No activity from this wallet yet</div>
        ) : (
          lines.map((line) => (
            <div key={line.hash} className={`mb-2 ${STATE_COLOR[line.state]}`}>
              [{formatTime(line.at)}] [{line.state.toUpperCase()}] {line.summary}
            </div>
          ))
        )}
      </div>
    </section>
  );
}
