import { Account, Contract, Keypair, TransactionBuilder, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { Ok } from "@stellar/stellar-sdk/contract";
import { contractDataKey } from "./ledger-keys";
import { CONTRACTS, NETWORK_PASSPHRASE } from "./config";
import { resolver, rpcServer } from "./clients";
import { read } from "./typed-call";
import { describeError, UserFacingError } from "./errors";
import type { CommitteeRef, Committee } from "./generated/resolver";

/**
 * Fixed, documented placeholder account for read-only simulations.
 * Reads need no auth; the seed is public and holds nothing.
 */
export const READ_SOURCE = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 3)).publicKey();

export interface PendingRotation {
  members: string[];
  threshold: number;
  executableAt: number;
}

const resolverKey = (tag: "CommitteeSpec" | "Rotation" | "Committee", id: bigint) =>
  contractDataKey(
    CONTRACTS.resolver,
    xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(tag), nativeToScVal(id, { type: "u64" })]),
  );

function decodePendingRotation(raw: unknown): PendingRotation | null {
  if (!raw || typeof raw !== "object") return null;
  const map = raw as Record<string, unknown>;
  const members = map.members;
  const threshold = map.threshold;
  const executableAt = map.executable_at ?? map.executableAt;
  if (!Array.isArray(members) || members.some((m) => typeof m !== "string")) return null;
  const thresholdNum = typeof threshold === "bigint" ? Number(threshold) : threshold;
  const execNum = typeof executableAt === "bigint" ? Number(executableAt) : executableAt;
  if (typeof thresholdNum !== "number" || typeof execNum !== "number") return null;
  return {
    members: members as string[],
    threshold: thresholdNum,
    executableAt: execNum,
  };
}

/** Reads the market's `CommitteeRef` from `DataKey::CommitteeSpec(marketId)`. */
export async function readCommitteeRef(marketId: bigint): Promise<CommitteeRef | null> {
  const { entries } = await rpcServer().getLedgerEntries(resolverKey("CommitteeSpec", marketId));
  const entry = entries[0];
  if (!entry) return null;
  return resolver().spec.scValToNative<CommitteeRef>(
    entry.val.contractData().val(),
    xdr.ScSpecTypeDef.scSpecTypeUdt(new xdr.ScSpecTypeUdt({ name: "CommitteeRef" })),
  );
}

/** Reads live committee state through `get_committee`. */
export async function readCommittee(committeeId: bigint): Promise<Committee> {
  const tx = await resolver().get_committee({ committee_id: committeeId });
  return read(tx, "resolver");
}

/** Reads `DataKey::Rotation(committeeId)`, or null when no rotation is pending. */
export async function readPendingRotation(committeeId: bigint): Promise<PendingRotation | null> {
  const { entries } = await rpcServer().getLedgerEntries(resolverKey("Rotation", committeeId));
  const entry = entries[0];
  if (!entry) return null;
  const raw = resolver().spec.scValToNative<unknown>(entry.val.contractData().val());
  return decodePendingRotation(raw);
}

async function simulateRaw(fn: string, args: xdr.ScVal[]): Promise<xdr.ScVal> {
  const source = new Account(READ_SOURCE, "0");
  const tx = new TransactionBuilder(source, { fee: "100", networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(CONTRACTS.resolver).call(fn, ...args))
    .setTimeout(30)
    .build();
  const sim = await rpcServer().simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new UserFacingError(describeError(sim, { contract: "resolver" }), sim);
  }
  return sim.result.retval;
}

/**
 * Simulation read of `market_committee_epoch` until the regenerated binding
 * exposes it (#488). Returns `[committeeId, epoch]` or null when not pinned.
 */
export async function readPinnedEpoch(
  marketId: bigint,
): Promise<{ committeeId: bigint; epoch: number } | null> {
  const retval = await simulateRaw("market_committee_epoch", [nativeToScVal(marketId, { type: "u64" })]);
  const decoded = resolver().spec.scValToNative<null | [bigint, number]>(retval);
  if (!decoded) return null;
  return { committeeId: decoded[0], epoch: decoded[1] };
}

/**
 * Simulation read of `committee_members_at`. `CommitteeNotFound` means no
 * snapshot exists yet ("not pinned"), which is not an error state.
 */
export async function readMembersAt(
  committeeId: bigint,
  epoch: number,
): Promise<{ members: string[]; threshold: number } | null> {
  try {
    const retval = await simulateRaw("committee_members_at", [
      nativeToScVal(committeeId, { type: "u64" }),
      nativeToScVal(epoch, { type: "u32" }),
    ]);
    // Result<(Vec<Address>, u32)> — unwrap Ok, treat Err as "not pinned".
    const unwrapped = retval instanceof Ok ? retval.unwrap() : retval;
    const decoded = resolver().spec.scValToNative<[string[], number]>(unwrapped as xdr.ScVal);
    return { members: decoded[0], threshold: decoded[1] };
  } catch {
    return null;
  }
}
