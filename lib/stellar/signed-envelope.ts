import { FeeBumpTransaction, Keypair, Networks, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { TESTNET_PASSPHRASE } from "./config";

export type SignedEnvelopeCode =
  | "ENVELOPE_PARSE"
  | "ENVELOPE_FEE_BUMP"
  | "ENVELOPE_CHANGED"
  | "ENVELOPE_NETWORK"
  | "ENVELOPE_NO_SIGNATURE"
  | "ENVELOPE_FOREIGN_SIGNER"
  | "ENVELOPE_FEE_CHANGED";

export class SignedEnvelopeError extends Error {
  constructor(
    public readonly code: SignedEnvelopeCode,
    message: string,
    public readonly original?: unknown,
  ) {
    super(message);
    this.name = "SignedEnvelopeError";
  }
}

export interface SignedEnvelopeReport {
  hash: string;
  signedBy: string;
  feeChanged?: { from: bigint; to: bigint };
}

export interface SignedEnvelopeOpts {
  networkPassphrase: string;
  signer: string;
  allowFeeChange?: { maxIncrease: bigint };
}

export function hasValidSignature(tx: Transaction, signer: string): boolean {
  let kp: Keypair;
  try {
    kp = Keypair.fromPublicKey(signer);
  } catch {
    return false;
  }
  const hint = kp.signatureHint();
  const hash = tx.hash();
  return (tx.signatures ?? []).some((decorated) => {
    if (!Buffer.from(decorated.hint()).equals(hint)) return false;
    try {
      return kp.verify(hash, Buffer.from(decorated.signature()));
    } catch {
      return false;
    }
  });
}

function parseEnvelope(xdrText: string, code: SignedEnvelopeCode, message: string, networkPassphrase: string): Transaction {
  try {
    const parsed = TransactionBuilder.fromXDR(xdrText, networkPassphrase);
    if (parsed instanceof FeeBumpTransaction) throw new SignedEnvelopeError(code, message);
    return parsed as Transaction;
  } catch (err) {
    if (err instanceof SignedEnvelopeError) throw err;
    throw new SignedEnvelopeError(code, message, err);
  }
}

function onlyFeeDiffers(requested: Transaction, signed: Transaction, opts: SignedEnvelopeOpts) {
  const a = requested.toEnvelope().v1().tx();
  const b = signed.toEnvelope().v1().tx();
  const identicalExceptFee =
    a.sourceAccount().toXDR("base64") === b.sourceAccount().toXDR("base64") &&
    a.seqNum().toString() === b.seqNum().toString() &&
    a.cond().toXDR("base64") === b.cond().toXDR("base64") &&
    a.memo().toXDR("base64") === b.memo().toXDR("base64") &&
    a.ext().toXDR("base64") === b.ext().toXDR("base64") &&
    a.operations().length === b.operations().length &&
    a.operations().every((op, i) => op.toXDR("base64") === b.operations()[i].toXDR("base64"));
  if (!identicalExceptFee) {
    throw new SignedEnvelopeError(
      "ENVELOPE_CHANGED",
      "The wallet returned a different transaction than the one you reviewed.",
    );
  }
  const from = BigInt(a.fee().toString());
  const to = BigInt(b.fee().toString());
  if (!opts.allowFeeChange || to <= from || to - from > opts.allowFeeChange.maxIncrease) {
    throw new SignedEnvelopeError(
      "ENVELOPE_FEE_CHANGED",
      "The wallet changed the fee of the transaction you reviewed.",
    );
  }
  return { from, to };
}

function signedOnAnotherNetwork(signedXdr: string, signer: string, configured: string): boolean {
  const candidates = [Networks.PUBLIC, TESTNET_PASSPHRASE, Networks.FUTURENET];
  for (const passphrase of candidates) {
    if (!passphrase || passphrase === configured) continue;
    try {
      const parsed = TransactionBuilder.fromXDR(signedXdr, passphrase);
      if (parsed instanceof FeeBumpTransaction) continue;
      if (hasValidSignature(parsed as Transaction, signer)) return true;
    } catch {
      // Not signed for this network.
    }
  }
  return false;
}

export function verifySignedEnvelope(
  requestedXdr: string,
  signedXdr: string,
  opts: SignedEnvelopeOpts,
): SignedEnvelopeReport {
  let requested: Transaction;
  let signed: Transaction;
  try {
    requested = parseEnvelope(requestedXdr, "ENVELOPE_PARSE", "The reviewed transaction could not be read.", opts.networkPassphrase);
  } catch (err) {
    if (err instanceof SignedEnvelopeError) throw err;
    throw new SignedEnvelopeError("ENVELOPE_PARSE", "The reviewed transaction could not be read.", err);
  }
  try {
    signed = parseEnvelope(signedXdr, "ENVELOPE_PARSE", "The wallet returned a transaction this app cannot read.", opts.networkPassphrase);
  } catch (err) {
    if (err instanceof SignedEnvelopeError) throw err;
    throw new SignedEnvelopeError("ENVELOPE_PARSE", "The wallet returned a transaction this app cannot read.", err);
  }
  if (requested.networkPassphrase !== opts.networkPassphrase || signed.networkPassphrase !== opts.networkPassphrase) {
    throw new SignedEnvelopeError("ENVELOPE_NETWORK", "The transaction is for a different network.");
  }

  let feeChanged: SignedEnvelopeReport["feeChanged"];
  if (!signed.hash().equals(requested.hash())) {
    feeChanged = onlyFeeDiffers(requested, signed, opts);
  }
  if (!hasValidSignature(signed, opts.signer)) {
    if (signedOnAnotherNetwork(signedXdr, opts.signer, opts.networkPassphrase)) {
      throw new SignedEnvelopeError("ENVELOPE_NETWORK", "The wallet signed for a different network.");
    }
    throw new SignedEnvelopeError(
      "ENVELOPE_NO_SIGNATURE",
      "The wallet did not sign with your connected account.",
    );
  }
  return { hash: signed.hash().toString("hex").toLowerCase(), signedBy: opts.signer, feeChanged };
}
