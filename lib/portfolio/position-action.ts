import type { HolderPosition } from "@/lib/stellar/my-positions";

export type PositionAction =
  | { kind: "close"; outcome: "Yes" | "No"; shares: bigint }
  | { kind: "redeem" }
  | { kind: "awaiting-resolution" }
  | { kind: "restore-first" }
  | { kind: "none" };

export function choosePositionActions(row: HolderPosition, ledgerNow: bigint | undefined): PositionAction[] {
  if (row.archived) return [{ kind: "restore-first" }];
  if (!row.market || (row.yes === 0n && row.no === 0n)) return [{ kind: "none" }];
  if (row.settlement !== null) return [{ kind: "redeem" }];
  if (ledgerNow === undefined) return [{ kind: "none" }];
  if (row.market.status.tag !== "Open" || ledgerNow >= row.market.close_time) {
    return [{ kind: "awaiting-resolution" }];
  }
  const actions: PositionAction[] = [];
  if (row.yes > 0n) actions.push({ kind: "close", outcome: "Yes", shares: row.yes });
  if (row.no > 0n) actions.push({ kind: "close", outcome: "No", shares: row.no });
  return actions;
}
