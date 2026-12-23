import { rpc, xdr } from "@stellar/stellar-sdk";
import type { AssembledTransaction } from "@stellar/stellar-sdk/contract";
import { rpcServer } from "./clients";
import { DEFAULT_BASE_RESERVE, readBaseReserve, spendableXlm } from "./reserve";

export { DEFAULT_BASE_RESERVE, spendableXlm };
export type { AccountReserve } from "./reserve";

export interface FeeBreakdown {
  /** Stroops: totalFee - resourceFee */
  inclusionFee: bigint;
  /** Stroops from SorobanTransactionData.resourceFee() */
  resourceFee: bigint;
  /** Stroops: BigInt(tx.built.fee) */
  totalFee: bigint;
  /** Stroops from simulation.minResourceFee */
  minResourceFee: bigint;
  resources: {
    instructions: number;
    readBytes: number;
    writeBytes: number;
    readEntries: number;
    writeEntries: number;
  };
}

export class SimulationError extends Error {
  constructor(message: string, public readonly response?: rpc.Api.SimulateTransactionResponse) {
    super(message);
    this.name = "SimulationError";
  }
}

/**
 * Extracts fee breakdown and footprint statistics from a simulated AssembledTransaction.
 * Arithmetic is kept strictly in bigint (stroops). Never passes through float/number.
 */
export function feeBreakdown(tx: AssembledTransaction<unknown>): FeeBreakdown {
  if (!tx || !tx.simulation) {
    throw new SimulationError("Transaction has no simulation data");
  }

  const sim = tx.simulation as rpc.Api.SimulateTransactionResponse;

  if (rpc.Api.isSimulationError(sim) || (sim as { error?: string }).error) {
    throw new SimulationError(
      String((sim as { error?: string }).error ?? "Simulation failed"),
      sim,
    );
  }

  if (rpc.Api.isSimulationRestore(sim) || "restorePreamble" in (sim as object)) {
    throw new SimulationError("Transaction requires footprint restore", sim);
  }

  const minResourceFee = BigInt(sim.minResourceFee ?? 0);
  const rawTx = tx.built;
  if (!rawTx) {
    throw new SimulationError("Transaction has not been built");
  }
  const totalFee = BigInt(rawTx.fee);

  const rawTxData = (sim as { transactionData?: unknown }).transactionData;
  if (!rawTxData) {
    throw new SimulationError("Simulation is missing transactionData");
  }

  const sorobanData: xdr.SorobanTransactionData =
    typeof (rawTxData as { build?: () => xdr.SorobanTransactionData }).build === "function"
      ? (rawTxData as { build: () => xdr.SorobanTransactionData }).build()
      : (rawTxData as xdr.SorobanTransactionData);

  const resourceFee = BigInt(sorobanData.resourceFee().toString());
  const inclusionFee = totalFee - resourceFee;

  const resources = sorobanData.resources();
  const footprint = resources.footprint();
  const readBytes =
    typeof (resources as { diskReadBytes?: () => number }).diskReadBytes === "function"
      ? (resources as { diskReadBytes: () => number }).diskReadBytes()
      : typeof (resources as unknown as { readBytes?: () => number }).readBytes === "function"
      ? (resources as unknown as { readBytes: () => number }).readBytes()
      : 0;

  return {
    inclusionFee,
    resourceFee,
    totalFee,
    minResourceFee,
    resources: {
      instructions: resources.instructions(),
      readBytes,
      writeBytes: resources.writeBytes(),
      readEntries: footprint.readOnly().length,
      writeEntries: footprint.readWrite().length,
    },
  };
}

/**
 * Reads the latest base reserve from the network if exposed in the ledger header XDR,
 * otherwise falls back to DEFAULT_BASE_RESERVE (0.5 XLM).
 */
export async function fetchBaseReserve(server: rpc.Server = rpcServer()): Promise<bigint> {
  return (await readBaseReserve(server)).baseReserve;
}
