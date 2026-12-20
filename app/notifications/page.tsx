"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useInbox } from "@/lib/notifications/InboxProvider";
import type { InboxItem } from "@/lib/notifications/store";
import { useWallet } from "@/lib/contexts/WalletContext";
import { formatUsdcDisplay } from "@/lib/format/money";
import { explorerTx, NETWORK_LABEL } from "@/lib/stellar/config";
import { formatUsdc } from "@/lib/stellar/units";
import { SafeText } from "@/components/safe-text";
import { parseOnChainMarketId, parseTraceId, routes } from "@/lib/routes";
import { useTranslations } from "@/lib/i18n/provider";
import { kindTitleKey, inboxBody, legacyMessageBody } from "@/lib/notifications/render";

type Filter = "all" | "trades" | "redemptions" | "reasoning" | "transactions";
const group = (item: InboxItem): Exclude<Filter, "all"> =>
  item.kind === "fill" || item.kind === "position-exited"
    ? "trades"
    : item.kind === "trace"
      ? "reasoning"
      : item.kind === "redeemable" || item.kind === "redeemed"
        ? "redemptions"
        : "transactions";

export default function NotificationsPage() {
  const t = useTranslations();
  const inbox = useInbox();
  const { address, openModal, isConnecting } = useWallet();
  const [filter, setFilter] = useState<Filter>("all");
  const labels: Record<Filter, string> = {
    all: t("inbox.filter.all"),
    trades: t("inbox.filter.trades"),
    redemptions: t("inbox.filter.redemptions"),
    reasoning: t("inbox.filter.reasoning"),
    transactions: t("inbox.filter.transactions"),
  };
  const counts = useMemo(() => {
    const next: Record<Filter, number> = { all: inbox.items.length, trades: 0, redemptions: 0, reasoning: 0, transactions: 0 };
    inbox.items.forEach(item => next[group(item)]++);
    return next;
  }, [inbox.items]);
  const items = inbox.items.filter(item => filter === "all" || group(item) === filter);
  return <main className="flex-grow py-8 px-gutter max-w-container-max-width mx-auto w-full">
    <div className="flex flex-wrap gap-4 justify-between items-center mb-6">
      <div><h1 className="font-headline-md text-headline-md">{t("inbox.header")}</h1><p className="text-sm text-on-surface-variant mt-1">{t("inbox.subtitle", { network: NETWORK_LABEL })}</p></div>
      {address && <button type="button" onClick={() => void inbox.markAllRead()} disabled={!inbox.unread} className="text-primary text-sm underline disabled:opacity-50">{t("inbox.markAllRead")}</button>}
    </div>
    {!address ? <section className="border border-outline-variant rounded-lg p-8 bg-surface-container-lowest">
      <h2 className="font-headline-sm text-headline-sm mb-2">{t("inbox.connectTitle")}</h2>
      <p className="text-on-surface-variant text-sm mb-4">{t("inbox.connectBody")}</p>
      <button onClick={() => void openModal()} disabled={isConnecting} className="px-4 py-2 bg-primary text-primary-foreground rounded-lg disabled:opacity-50">{isConnecting ? "Connecting…" : "Connect wallet"}</button>
    </section> : <div className="grid gap-6 md:grid-cols-[220px_minmax(0,1fr)]">
      <aside>
        <nav aria-label="Notification filters" className="space-y-1">{(Object.keys(labels) as Filter[]).map(key => <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)} className={`w-full flex justify-between text-sm p-3 rounded ${key === filter ? "bg-surface-container-high text-primary font-bold" : "text-on-surface-variant hover:bg-surface-container"}`}><span>{labels[key]}</span><span>{counts[key]}</span></button>)}</nav>
        <p className="text-xs text-on-surface-variant leading-relaxed mt-6">{t("inbox.scopeNote")}</p>
      </aside>
      <section aria-label="Wallet inbox" className="space-y-3">
        {inbox.status === "memory" && <p role="status" className="p-3 border border-outline-variant text-sm">{t("inbox.memoryNote")}</p>}
        {inbox.error && <p role="status" className="text-error text-sm">{inbox.error} Retrying while this tab is visible.</p>}
        {inbox.burst && <p className="text-xs text-on-surface-variant">{inbox.burst.count} network events received in a batch.{inbox.burst.overflow > 0 && ` ${inbox.burst.overflow} more events while this tab was hidden; open a market to refresh its history.`}</p>}
        {inbox.status === "loading" && <div role="status" className="p-6 bg-surface-container-low motion-safe:animate-pulse">{t("inbox.loading")}</div>}
        {inbox.status !== "loading" && items.length === 0 && <p className="p-8 border border-dashed border-outline-variant rounded-lg text-sm text-on-surface-variant">{filter === "all" ? t("inbox.emptyAll") : t("inbox.empty", { filter: labels[filter] })}</p>}
        {items.map(item => {
          const legacy = legacyMessageBody(item);
          return <article key={item.id} className={`border rounded-lg p-4 ${item.readAt === null ? "border-primary bg-surface-container-lowest" : "border-outline-variant bg-surface"}`}>
            <div className="flex flex-wrap justify-between gap-2"><h2 className="font-bold text-sm">{t(kindTitleKey(item.kind))}{item.readAt === null && <span className="text-primary text-xs ms-2">{t("inbox.unread")}</span>}</h2><time dateTime={new Date(item.createdAt).toISOString()} className="text-xs text-on-surface-variant">{new Date(item.createdAt).toLocaleString()}</time></div>
            <p className="text-sm mt-2">{legacy !== null ? <SafeText text={legacy} /> : inboxBody(item, t)}</p>
            <div className="flex flex-wrap gap-4 mt-3 text-xs text-primary">
              {(() => {
                const chainId = item.marketId ? parseOnChainMarketId(item.marketId) : null;
                return chainId ? <Link className="underline" href={routes.marketsQuickView({ onChainId: chainId })}>View market #{item.marketId}</Link> : null;
              })()}
              {(() => {
                const traceId = item.kind === "trace" && item.data.traceId ? parseTraceId(item.data.traceId) : null;
                return traceId ? <Link className="underline" href={routes.reasoningDetail({ traceId })}>Read reasoning</Link> : null;
              })()}
              {(() => {
                // The user decides whether to sell; nothing is sold automatically (#475).
                const chainId = item.kind === "position-exited" && item.marketId ? parseOnChainMarketId(item.marketId) : null;
                return chainId ? <Link className="underline" href={routes.market({ onChainId: chainId })}>Review position and sell</Link> : null;
              })()}
              {item.txHash && <a className="underline" href={explorerTx(item.txHash) ?? undefined} target="_blank" rel="noreferrer">View transaction</a>}
              {item.readAt === null && <button type="button" onClick={() => void inbox.markRead([item.id])} className="underline">{t("inbox.markRead")}</button>}
            </div>
          </article>;
        })}
      </section>
    </div>}
  </main>;
}
