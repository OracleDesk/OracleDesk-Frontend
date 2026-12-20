import type { TraceVerdict as ContractVerdict } from "./generated/reasoning-registry";
import type { Capability } from "./capability-registry";

/**
 * Signature state from the contract's `signature_verdict` view.
 * `Unsupported` means the deployed Wasm lacks the signature capability.
 */
export type SignatureState =
  | { kind: "Valid" }
  | { kind: "NotSigned" }
  | { kind: "WrongAgent" }
  | { kind: "KeyCompromised"; since: bigint }
  | { kind: "Unsupported" };

export interface TraceTrust {
  contractVerdict: ContractVerdict | { tag: "Unknown"; raw: string };
  signature: SignatureState;
  publishedAt: bigint;
  checkedAtLedger: number;
}

/** Combined verdict with fail-closed precedence. */
export type CombinedVerdict =
  | "Valid"
  | "HashMismatch"
  | "Unsigned"
  | "WrongAgent"
  | "Unknown"
  | { Flagged: string }
  | { AgentRevokedAfter: bigint }
  | { KeyCompromised: bigint }
  | { Late: true };

/**
 * Combines a local verdict with on-chain trust data.
 * Precedence (most severe first): HashMismatch → KeyCompromised → WrongAgent
 * → AgentRevokedAfter → Flagged → Unknown → Late → Unsigned → Valid.
 * Never upgrades a local failure because the contract says Valid.
 */
export function combineVerdict(
  local: CombinedVerdict,
  trust: TraceTrust | null,
  signingSupported: boolean,
): CombinedVerdict {
  const rank = (v: CombinedVerdict): number => {
    if (v === "HashMismatch") return 0;
    if (typeof v === "object" && "KeyCompromised" in v) return 1;
    if (v === "WrongAgent") return 2;
    if (typeof v === "object" && "AgentRevokedAfter" in v) return 3;
    if (typeof v === "object" && "Flagged" in v) return 4;
    if (v === "Unknown") return 5;
    if (typeof v === "object" && "Late" in v) return 6;
    if (v === "Unsigned") return 7;
    return 8;
  };

  let result = local;

  if (trust) {
    // Contract verdict downgrades
    const cv = trust.contractVerdict;
    if (cv.tag === "Unknown") {
      if (rank(result) > rank("Unknown")) result = "Unknown";
    } else if (cv.tag === "HashMismatch") {
      result = "HashMismatch";
    } else if (cv.tag === "AgentRevokedAfter") {
      const v: CombinedVerdict = { AgentRevokedAfter: cv.values[0] };
      if (rank(result) > rank(v)) result = v;
    } else if (cv.tag === "Flagged") {
      const v: CombinedVerdict = { Flagged: cv.values[0] };
      if (rank(result) > rank(v)) result = v;
    }

    // Signature verdict downgrades
    const sig = trust.signature;
    if (sig.kind === "KeyCompromised") {
      const v: CombinedVerdict = { KeyCompromised: sig.since };
      if (rank(result) > rank(v)) result = v;
    } else if (sig.kind === "WrongAgent") {
      if (rank(result) > rank("WrongAgent")) result = "WrongAgent";
    } else if (sig.kind === "NotSigned" && signingSupported) {
      if (rank(result) > rank("Unsigned")) result = "Unsigned";
    }
  }

  return result;
}

/**
 * Re-reads trust uncached and throws unless the verdict is Valid
 * (or Unsigned on old Wasm without signing support).
 */
export async function assertTraceCopyable(
  readTrust: () => Promise<TraceTrust>,
  signingSupported: boolean,
  describe: (v: CombinedVerdict) => { label: string },
): Promise<void> {
  const trust = await readTrust();
  const verdict = combineVerdict("Valid", trust, signingSupported);
  const acceptable = verdict === "Valid" || (verdict === "Unsigned" && !signingSupported);
  if (!acceptable) {
    const { label } = describe(verdict);
    throw new Error(`This trace can't be copied: ${label}.`);
  }
}
