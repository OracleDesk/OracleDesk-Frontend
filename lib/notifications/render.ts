import type { InboxItem } from "./store";
import type { Translator } from "@/lib/i18n";
import { formatUsdcDisplay } from "@/lib/format/money";
import { formatUsdc } from "@/lib/stellar/units";
import { isolateUntrusted } from "@/lib/text-safety";

/** Maps an InboxKind to its `inbox.title.*` catalog key. A missing key is a type error. */
export function kindTitleKey(kind: InboxItem["kind"]): `inbox.title.${InboxItem["kind"]}` {
  return `inbox.title.${kind}` as `inbox.title.${InboxItem["kind"]}`;
}

/**
 * Builds the translated body for an inbox item. Amounts are formatted first
 * and passed as ICU parameters, never concatenated into a sentence.
 * Untrusted question text is isolated with FSI…PDI.
 */
export function inboxBody(item: InboxItem, t: Translator): string {
  const d = item.data;
  switch (item.kind) {
    case "fill":
      return t("inbox.body.fill", {
        action: d.action ?? "",
        shares: formatUsdc(BigInt(d.sharesRaw ?? "0"), { maxDecimals: 2 }),
        direction: d.direction ?? "",
        amount: formatUsdcDisplay(BigInt(d.collateralRaw ?? "0")),
      });
    case "redeemable":
      return t("inbox.body.redeemable", {
        marketId: item.marketId ?? "",
        outcome: d.outcome === "Void" ? "Void" : d.outcome ?? "",
      });
    case "redeemed":
      return t("inbox.body.redeemed", {
        amount: formatUsdcDisplay(BigInt(d.payoutRaw ?? "0")),
      });
    case "trace":
      return t("inbox.body.trace", {
        marketId: item.marketId ?? "",
        action: d.action ?? "",
      });
    case "tx-failed": {
      // Old rows may still carry a pre-localized message; render it as a parameter.
      const message = d.message ?? (d.reason === "expired" ? "Transaction expired" : d.reason === "error" ? d.errorCode ?? "" : "");
      return t("inbox.body.tx-failed", { action: d.action ?? "", message });
    }
    case "tx-pending":
      return t("inbox.body.tx-pending", { action: d.action ?? "" });
    case "deadline-near":
      return t("inbox.body.deadline-near", { marketId: item.marketId ?? "" });
    case "deadline-passed":
      return t("inbox.body.deadline-passed", { marketId: item.marketId ?? "" });
    case "storage-expiring":
      return t("inbox.body.storage-expiring", {
        entry: d.entryKind ?? "entry",
        marketId: item.marketId ?? "",
        days: Number(d.ttlDays ?? "0"),
      });
    case "position-exited":
      return t("inbox.body.position-exited", {
        marketId: item.marketId ?? "",
        reason: isolateUntrusted(d.reason ?? ""),
      });
  }
}

/** Fallback body for legacy rows that still carry `data.message`. */
export function legacyMessageBody(item: InboxItem): string | null {
  return typeof item.data.message === "string" && item.data.message.length > 0
    ? isolateUntrusted(item.data.message)
    : null;
}
