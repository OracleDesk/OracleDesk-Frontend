"use client";

import { useQuery } from "@tanstack/react-query";
import { CONTRACTS } from "@/lib/stellar/config";
import {
  readCommittee,
  readCommitteeRef,
  readMembersAt,
  readPendingRotation,
  readPinnedEpoch,
  type PendingRotation,
} from "@/lib/stellar/resolver-committee";
import type { Committee, CommitteeRef } from "@/lib/stellar/generated/resolver";

export type CommitteeView =
  | { status: "not-committee" }
  | { status: "loading" }
  | {
      status: "ready";
      ref: CommitteeRef;
      committee: Committee;
      pending: PendingRotation | null;
      pinned: { committeeId: bigint; epoch: number } | null;
      inForce: { members: string[]; threshold: number } | null;
    }
  | { status: "archived" }
  | { status: "error"; message: string };

/**
 * Loads the market's committee, any pending rotation, and the pinned epoch
 * members. No wallet required.
 */
export function useResolverCommittee(marketId: bigint | null) {
  return useQuery({
    queryKey: ["resolver", "committee", CONTRACTS.resolver, marketId?.toString()],
    enabled: marketId !== null,
    queryFn: async (): Promise<CommitteeView> => {
      if (marketId === null) return { status: "not-committee" };
      try {
        const ref = await readCommitteeRef(marketId);
        if (!ref) return { status: "not-committee" };
        const [committee, pending, pinned] = await Promise.all([
          readCommittee(ref.committee_id),
          readPendingRotation(ref.committee_id),
          readPinnedEpoch(marketId),
        ]);
        const inForce = pinned ? await readMembersAt(ref.committee_id, pinned.epoch) : null;
        return { status: "ready", ref, committee, pending, pinned, inForce };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not load committee data.";
        if (/restore|archiv/i.test(message)) return { status: "archived" };
        return { status: "error", message };
      }
    },
    staleTime: 60_000,
  });
}
