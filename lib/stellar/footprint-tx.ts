import { Transaction, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import type { Signer } from "./clients";

export type FootprintMethod = "restoreFootprint" | "extendFootprintTtl";

export class FootprintTransaction {
  readonly options: { method: FootprintMethod; networkPassphrase: string };
  signed?: Transaction;

  constructor(
    readonly built: Transaction,
    readonly simulation: rpc.Api.SimulateTransactionSuccessResponse,
    private readonly signer: Signer,
    method: FootprintMethod,
    networkPassphrase: string,
  ) {
    this.options = { method, networkPassphrase };
  }

  get result(): null {
    return null;
  }

  async sign(): Promise<void> {
    const { signedTxXdr, error } = await this.signer.signTransaction(this.built.toXDR(), {
      networkPassphrase: this.options.networkPassphrase,
      address: this.signer.publicKey,
    });
    if (error) throw error;
    const signed = TransactionBuilder.fromXDR(signedTxXdr, this.options.networkPassphrase) as Transaction;
    if (signed.hash().toString("hex") !== this.built.hash().toString("hex")) {
      throw new Error("The wallet changed the footprint transaction while signing.");
    }
    this.signed = signed;
  }
}