"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { AddressInput } from "@/components/ui/address-input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { TxReview } from "@/components/tx-review";
import { useEnableUsdc, useUsdcTransfer, useUsdcTrustline, type PreparedWriteReview } from "@/lib/hooks/useStellar";
import { knownAddresses } from "@/lib/stellar/address-book";
import type { PolicyCheckedAddress } from "@/lib/stellar/address-policy";
import { describeError } from "@/lib/stellar/errors";
import type { ReviewModel } from "@/lib/stellar/tx-decode";
import { parseUsdc } from "@/lib/stellar/units";

interface WalletActionProps {
  address: string;
  onClose: () => void;
  onAnnounce: (message: string) => void;
}

export function UsdcSendDialog({ address, onClose, onAnnounce }: WalletActionProps) {
  const [recipient, setRecipient] = useState("");
  const [validated, setValidated] = useState<PolicyCheckedAddress | null>(null);
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState<{ current: ReviewModel; previous?: ReviewModel } | null>(null);
  const resolver = useRef<((approved: boolean) => void) | null>(null);
  const transfer = useUsdcTransfer();

  useEffect(() => () => { resolver.current?.(false); }, []);
  const submittedHash = transfer.phase.name === "pending" ? transfer.phase.hash : null;
  useEffect(() => {
    if (submittedHash) onAnnounce("USDC transfer submitted");
  }, [submittedHash, onAnnounce]);

  const review: PreparedWriteReview = (_prepared, current, previous) => new Promise((resolve) => {
    resolver.current = resolve;
    setModel({ current, previous });
  });

  function finishReview(approved: boolean) {
    const resolve = resolver.current;
    resolver.current = null;
    setModel(null);
    resolve?.(approved);
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!validated || transfer.isPending) return;
    setError(null);
    let rawAmount: bigint;
    try {
      rawAmount = parseUsdc(amount);
      if (rawAmount <= 0n) throw new Error();
    } catch {
      setError("Enter a valid USDC amount greater than zero.");
      return;
    }
    onAnnounce("Preparing USDC transfer");
    try {
      await transfer.mutateAsync({ to: validated, amount: rawAmount, review });
      onAnnounce("USDC transfer confirmed");
      onClose();
    } catch (cause) {
      const result = describeError(cause);
      if (result.kind === "rejected") {
        onAnnounce("USDC transfer cancelled");
        return;
      }
      setError(result.message);
      onAnnounce(`USDC transfer failed. ${result.message}`);
    }
  }

  return (
    <>
      <Dialog open={!model} onOpenChange={(open) => { if (!open && !transfer.isPending) onClose(); }}>
        <DialogContent>
          <DialogTitle>Withdraw USDC</DialogTitle>
          <DialogDescription>Send USDC from your connected wallet.</DialogDescription>
          <form onSubmit={send} className="space-y-4">
            <div>
              <label htmlFor="withdraw-recipient">Recipient address</label>
              <AddressInput id="withdraw-recipient" value={recipient} onChange={setRecipient} onValidated={setValidated}
                policy="recipient" expect="account" known={knownAddresses(address)} disabled={transfer.isPending} />
            </div>
            <div>
              <label htmlFor="withdraw-amount">Amount in USDC</label>
              <input id="withdraw-amount" inputMode="decimal" autoComplete="off" required value={amount}
                onChange={(event) => setAmount(event.target.value)} disabled={transfer.isPending}
                className="block w-full rounded border border-outline-variant bg-surface p-2" />
            </div>
            {error && <p className="text-sm text-error">{error}</p>}
            <button type="submit" disabled={!validated || transfer.isPending}
              className="min-h-10 rounded bg-primary px-4 text-primary-foreground disabled:opacity-50">
              {transfer.isPending ? "Processing…" : "Review transfer"}
            </button>
          </form>
        </DialogContent>
      </Dialog>
      {model && <TxReview model={model.current} changedFrom={model.previous}
        onConfirm={() => finishReview(true)} onCancel={() => finishReview(false)} />}
    </>
  );
}

export function UsdcReceivePanel({ address, onClose, onAnnounce }: WalletActionProps) {
  const trustline = useUsdcTrustline(address);
  const enable = useEnableUsdc();
  const [message, setMessage] = useState<string | null>(null);

  async function run(label: string, action: () => Promise<unknown>, success: string) {
    setMessage(null);
    try {
      await action();
      setMessage(success);
      onAnnounce(success);
    } catch (cause) {
      const result = describeError(cause);
      const outcome = result.kind === "rejected" ? `${label} cancelled` : result.message;
      setMessage(outcome);
      onAnnounce(outcome);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !enable.isPending) onClose(); }}>
      <DialogContent>
        <DialogTitle>Deposit USDC</DialogTitle>
        <DialogDescription>Use this Stellar address to receive USDC on the selected network.</DialogDescription>
        <p className="break-all font-data-mono">{address}</p>
        <button type="button" className="min-h-10 rounded border border-outline-variant px-3 text-primary"
          onClick={() => void run("Copy", () => navigator.clipboard.writeText(address), "Wallet address copied")}>
          Copy wallet address
        </button>
        {trustline.isPending && <p>Checking USDC trustline…</p>}
        {trustline.isError && <p>{describeError(trustline.error).message}</p>}
        {trustline.data?.kind === "account-missing" && <p>Fund this Stellar account with XLM to receive USDC.</p>}
        {trustline.data?.kind === "missing" && (
          <button type="button" className="min-h-10 rounded bg-primary px-3 text-primary-foreground disabled:opacity-50" disabled={enable.isPending}
            onClick={() => void run("Enable USDC", () => enable.mutateAsync(), "USDC trustline confirmed")}>
            {enable.isPending ? "Enabling USDC…" : "Enable USDC"}
          </button>
        )}
        {message && <p>{message}</p>}
      </DialogContent>
    </Dialog>
  );
}
