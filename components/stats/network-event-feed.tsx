"use client";

import { useCallback, useState } from "react";
import { useRealtimeBatch } from "@/lib/realtime/RealtimeProvider";
import { eventKey, type RealtimeEvent } from "@/lib/realtime/types";
import { useLatency } from "@/lib/hooks/useDiagnostics";

export interface FeedLine {
  key: string;
  at: number;
  text: string;
  href?: string;
}

function toFeedLine(event: RealtimeEvent): FeedLine | null {
  const at = event.receivedAt;
  if (event.type === "TRADE_EXECUTED") {
    const p = event.payload;
    return {
      key: eventKey(event),
      at,
      text: `Trade on market #${p.onChainMarketId}: ${p.isBuy ? "BUY" : "SELL"} ${p.direction}`,
      href: `/market/${p.onChainMarketId}`,
    };
  }
  if (event.type === "REASONING_PUBLISHED") {
    const p = event.payload;
    return {
      key: eventKey(event),
      at,
      text: `Trace #${p.onChainTraceId} published by agent`,
      href: `/market/${p.onChainMarketId}`,
    };
  }
  if (event.type === "MARKET_PRICE") {
    const p = event.payload;
    return {
      key: `price:${p.eventId}`,
      at,
      text: `Price update market #${p.onChainMarketId}: ${(p.priceYesBps / 100).toFixed(1)}% YES`,
      href: `/market/${p.onChainMarketId}`,
    };
  }
  return null;
}

/** Newest first, deduped by event key, capped at `max`. */
export function mergeFeed(prev: FeedLine[], next: FeedLine[], max: number): FeedLine[] {
  const seen = new Set<string>();
  const out: FeedLine[] = [];
  for (const line of [...next, ...prev]) {
    if (seen.has(line.key)) continue;
    seen.add(line.key);
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

function formatTime(at: number): string {
  return new Date(at).toLocaleTimeString("en-GB", { hour12: false });
}

export function NetworkEventFeed() {
  const [lines, setLines] = useState<FeedLine[]>([]);
  const onBatch = useCallback((batch: RealtimeEvent[]) => {
    const mapped = batch.map(toFeedLine).filter((l): l is FeedLine => l !== null);
    if (mapped.length > 0) setLines((prev) => mergeFeed(prev, mapped, 30));
  }, []);
  useRealtimeBatch(onBatch);
  const { data: latency } = useLatency();

  return (
    <div className="bg-on-background text-primary p-6 rounded-lg font-data-mono text-[11px] h-[320px] overflow-hidden flex flex-col shadow-2xl">
      <div className="flex items-center justify-between mb-4 border-b border-white/10 pb-2">
        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-secondary animate-pulse"></span>
          <span className="text-white/70 font-bold uppercase tracking-widest text-[10px]">
            Network Events
          </span>
        </div>
        <span className="text-white/30 text-[9px]">
          {latency?.latestLedger != null ? `Ledger ${latency.latestLedger}` : "—"}
        </span>
      </div>
      <div className="flex-1 space-y-2 overflow-y-auto custom-scrollbar pe-2">
        {lines.length === 0 ? (
          <div className="text-white/50">Waiting for network events</div>
        ) : (
          lines.map((line) => (
            <div key={line.key} className="flex gap-3">
              <span className="text-white/20 whitespace-nowrap">[{formatTime(line.at)}]</span>
              <span className="text-white/80">{line.text}</span>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
