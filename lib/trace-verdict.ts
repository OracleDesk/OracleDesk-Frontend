import type { TraceVerdict } from "./stellar/generated/reasoning-registry";

/** Local combined verdict display type. */
export type LocalVerdict =
  | "Valid"
  | "HashMismatch"
  | "Unsigned"
  | "WrongAgent"
  | "Unknown"
  | { Flagged: string }
  | { AgentRevokedAfter: bigint }
  | { KeyCompromised: bigint }
  | { Late: true };

/** Maps a verdict to a display label/variant. Fails closed: anything but Valid shows a warning. */
export function describeVerdict(verdict: LocalVerdict | TraceVerdict): { label: string; variant: "ok" | "warning"; reason?: string } {
  const tag = typeof verdict === "string" ? verdict : (verdict as { tag?: string }).tag;
  const values = typeof verdict === "string" ? [] : ((verdict as { values?: readonly unknown[] }).values ?? []);
  switch (tag) {
    case "Valid":
      return { label: "Verified", variant: "ok" };
    case "Flagged":
      return { label: "Flagged", variant: "warning", reason: String(values[0] ?? "") };
    case "HashMismatch":
      return { label: "Hash mismatch", variant: "warning" };
    case "AgentRevokedAfter":
      return { label: "Agent revoked", variant: "warning", reason: `revoked at ledger ${values[0]}` };
    case "KeyCompromised":
      return { label: "Signing key compromised", variant: "warning", reason: `compromised since ${Number(values[0] ?? 0) * 1000}` };
    case "WrongAgent":
      return { label: "Signature mismatch", variant: "warning", reason: "The trace was signed by a key bound to a different agent." };
    case "Unsigned":
      return { label: "Unsigned", variant: "warning" };
    case "Late":
      return { label: "Late", variant: "warning" };
    case "Unknown":
    default:
      return { label: "Unverifiable", variant: "warning" };
  }
}
