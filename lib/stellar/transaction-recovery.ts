import type { TxPhase } from "./tx-lifecycle";
import type { TxDescribedError } from "./errors";

export type RecoveryKind = "fee-bump" | "rebuild" | "none";

export function classifyRecovery(error: TxDescribedError, phase: TxPhase): RecoveryKind {
  if (phase.name === "stuck") return "fee-bump";
  if (error.resultCode === "txInsufficientFee" || error.submission === "try-again-later") return "fee-bump";
  if (error.resultCode === "txTooLate" || error.resultCode === "txBadSeq" || phase.name === "expired") return "rebuild";
  return "none";
}
