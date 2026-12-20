"use client";

/**
 * Shows resolver committee membership, rounds and pending rotations for a market.
 * Issue #231, live data via #447
 */

import React from "react";
import { shortAddress } from "@/lib/stellar/units";
import { useResolverCommittee } from "@/lib/hooks/useResolverCommittee";
import type { Committee, CommitteeRef } from "@/lib/stellar/generated/resolver";
import type { PendingRotation } from "@/lib/stellar/resolver-committee";
import { getLedgerNow } from "@/lib/stellar/ledger-clock";

export interface CommitteePanelProps {
  refInfo: CommitteeRef;
  committee: Committee;
  pending: PendingRotation | null;
  pinned: { committeeId: bigint; epoch: number } | null;
  inForce: { members: string[]; threshold: number } | null;
  className?: string;
}

function formatDuration(seconds: number): string {
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86400)}d`;
}

export function CommitteePanel({ refInfo, committee, pending, pinned, inForce, className = "" }: CommitteePanelProps) {
  const nowSec = getLedgerNow() ?? Math.floor(Date.now() / 1000);
  const canExecuteRotation = pending !== null && nowSec >= pending.executableAt;

  const currentMembers = committee.members;
  const pendingSet = pending ? new Set(pending.members) : null;
  const added = pendingSet ? pending.members.filter((m) => !currentMembers.includes(m)) : [];
  const removed = pendingSet ? currentMembers.filter((m) => !pendingSet.has(m)) : [];

  return (
    <div className={`rounded-lg border border-outline-variant bg-surface-container-lowest p-4 ${className}`}>
      <div className="mb-3 flex items-center justify-between">
        <h3 className="font-headline-sm text-sm font-semibold text-on-surface">
          Committee #{refInfo.committee_id.toString()}
        </h3>
        <span className="rounded bg-surface-container px-2 py-0.5 text-xs text-on-surface-variant">
          Epoch {committee.epoch}
        </span>
      </div>

      <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        <dt className="text-on-surface-variant">Admin</dt>
        <dd className="font-data-mono text-on-surface">{shortAddress(committee.admin, 6, 4)}</dd>
        <dt className="text-on-surface-variant">Threshold</dt>
        <dd className="text-on-surface">{committee.threshold} of {committee.members.length}</dd>
        <dt className="text-on-surface-variant">Rotation delay</dt>
        <dd className="text-on-surface">{formatDuration(Number(committee.rotation_delay))}</dd>
        <dt className="text-on-surface-variant">Min epoch</dt>
        <dd className="text-on-surface">{refInfo.min_epoch}</dd>
        <dt className="text-on-surface-variant">Max rotation delta</dt>
        <dd className="text-on-surface">{refInfo.max_rotation_delta}</dd>
        <dt className="text-on-surface-variant">Dispute window</dt>
        <dd className="text-on-surface">{formatDuration(Number(refInfo.dispute_window))}</dd>
      </dl>

      {committee.epoch - refInfo.min_epoch >= refInfo.max_rotation_delta - 1 && (
        <div role="alert" className="mb-3 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300">
          Rotation is within one step of max_rotation_delta ({refInfo.max_rotation_delta}).
        </div>
      )}

      <div className="mb-3">
        <p className="mb-1 text-xs font-medium text-on-surface-variant">Members ({currentMembers.length})</p>
        <ul className="space-y-0.5">
          {currentMembers.map((address) => (
            <li key={address} className="flex items-center justify-between text-xs">
              <span className="font-data-mono text-on-surface">{shortAddress(address, 8, 4)}</span>
            </li>
          ))}
        </ul>
      </div>

      {pinned && inForce && (
        <div className="mb-3">
          <p className="mb-1 text-xs font-medium text-on-surface-variant">
            In force at pinned epoch {pinned.epoch} ({inForce.members.length})
          </p>
          <ul className="space-y-0.5">
            {inForce.members.map((address) => (
              <li key={address} className="font-data-mono text-xs text-on-surface">
                {shortAddress(address, 8, 4)}
              </li>
            ))}
          </ul>
        </div>
      )}

      {pending && (
        <div className="rounded border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950">
          <p className="mb-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
            Pending rotation —{" "}
            {canExecuteRotation
              ? "ready to execute"
              : `executable in ${formatDuration(Math.max(0, pending.executableAt - nowSec))}`}
          </p>
          <p className="mb-1 text-xs text-amber-700 dark:text-amber-400">
            New threshold: {pending.threshold} of {pending.members.length}
          </p>
          {added.length > 0 && (
            <p className="mb-1 text-xs text-amber-700 dark:text-amber-400">
              Added: {added.map((m) => shortAddress(m, 6, 4)).join(", ")}
            </p>
          )}
          {removed.length > 0 && (
            <p className="mb-1 text-xs text-amber-700 dark:text-amber-400">
              Removed: {removed.map((m) => shortAddress(m, 6, 4)).join(", ")}
            </p>
          )}
          <ul className="space-y-0.5">
            {pending.members.map((m) => (
              <li key={m} className="font-data-mono text-xs text-amber-700 dark:text-amber-400">
                {shortAddress(m, 8, 4)}
              </li>
            ))}
          </ul>
          {canExecuteRotation && (
            <p className="mt-2 text-xs text-on-surface-variant">
              Rotation can be executed.
            </p>
          )}
        </div>
      )}

      {!pending && (
        <p className="text-xs text-on-surface-variant">No pending rotation.</p>
      )}
    </div>
  );
}

/**
 * Fetches and displays the committee for a market that uses `ResolutionSpec::Committee`.
 */
interface MarketCommitteeSectionProps {
  marketId: bigint;
}

export function MarketCommitteeSection({ marketId }: MarketCommitteeSectionProps) {
  const { data, isLoading, error } = useResolverCommittee(marketId);

  if (isLoading || data?.status === "loading") {
    return <div className="text-xs text-on-surface-variant">Loading committee…</div>;
  }
  if (data?.status === "archived") {
    return (
      <div className="text-xs text-on-surface-variant">
        Committee data is archived on the ledger; it must be restored before attestation.
      </div>
    );
  }
  if (data?.status === "error") {
    return <div className="text-xs text-error">{data.message}</div>;
  }
  if (!data || data.status === "not-committee") return null;
  if (error) return <div className="text-xs text-error">Could not load committee data.</div>;

  return (
    <CommitteePanel
      refInfo={data.ref}
      committee={data.committee}
      pending={data.pending}
      pinned={data.pinned}
      inForce={data.inForce}
    />
  );
}
