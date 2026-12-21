"use client";

import { useEffect, useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useRedeem, useSell, type PreparedWriteReview } from "@/lib/hooks/useStellar";
import { choosePositionActions, type PositionAction } from "@/lib/portfolio/position-action";
import { describeError } from "@/lib/stellar/errors";
import type { HolderPosition } from "@/lib/stellar/my-positions";

type WriteAction = Extract<PositionAction, { kind: "close" | "redeem" }>;

export function PositionActions({
  row, ledgerNow, review, slippageBps, disabledReason, onAnnounce,
}: {
  row: HolderPosition;
  ledgerNow: bigint | undefined;
  review: PreparedWriteReview;
  slippageBps: number;
  disabledReason?: string;
  onAnnounce: (message: string) => void;
}) {
  const sell = useSell();
  const redeem = useRedeem();
  const queryClient = useQueryClient();
  const reasonId = useId();
  const [failure, setFailure] = useState<{ message: string; retry?: WriteAction } | null>(null);
  const disabled = Boolean(disabledReason || sell.isPending || redeem.isPending);
  const actions = choosePositionActions(row, ledgerNow);
  const submittedHash = sell.phase?.name === "pending" ? sell.phase.hash
    : redeem.phase?.name === "pending" ? redeem.phase.hash : null;
  useEffect(() => {
    if (submittedHash) onAnnounce(`Transaction submitted for market #${row.marketId}`);
  }, [submittedHash, onAnnounce, row.marketId]);

  async function execute(action: WriteAction) {
    setFailure(null);
    const label = action.kind === "close" ? `Close ${action.outcome.toUpperCase()}` : "Redeem";
    onAnnounce(`Preparing to ${label.toLowerCase()} on market #${row.marketId}`);
    try {
      if (action.kind === "close") {
        await sell.mutateAsync({
          marketId: row.marketId, outcome: action.outcome, shares: action.shares,
          mode: "all", slippageBps, review,
        });
      } else {
        await redeem.mutateAsync({ marketId: row.marketId, review });
      }
      onAnnounce(`${label} confirmed on market #${row.marketId}`);
      void queryClient.invalidateQueries({ queryKey: ["stellar"] });
    } catch (error) {
      const result = describeError(error);
      if (result.kind === "rejected") {
        onAnnounce(`${label} cancelled`);
        return;
      }
      setFailure({ message: result.message, retry: action.kind === "close" && result.code === "SlippageExceeded" ? action : undefined });
      onAnnounce(`${label} failed. ${result.message}`);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {actions.map((action) => {
        if (action.kind === "awaiting-resolution") return <span key={action.kind}>Awaiting resolution</span>;
        if (action.kind !== "close" && action.kind !== "redeem") return null;
        const label = action.kind === "close" ? `Close ${action.outcome.toUpperCase()}`
          : row.valueRaw === 0n ? "Clear position (no payout)" : "Redeem";
        return (
          <button
            key={label} type="button" disabled={disabled} aria-describedby={disabledReason ? reasonId : undefined}
            className="min-h-10 rounded border border-outline-variant px-3 text-primary focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
            onClick={() => void execute(action)}
          >
            {label}
          </button>
        );
      })}
      {disabledReason && <span id={reasonId} className="sr-only">{disabledReason}</span>}
      {failure && <span className="text-error">{failure.message}</span>}
      {failure?.retry && actions.some((action) => action.kind === "close") && (
        <button type="button" disabled={disabled} onClick={() => {
          const retry = failure.retry;
          if (retry) void execute(retry);
        }} className="min-h-10 text-primary underline">
          Retry with a fresh quote
        </button>
      )}
    </div>
  );
}
