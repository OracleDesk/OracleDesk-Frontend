export type MarketRoomListener = (marketIds: ReadonlySet<string>) => void;

class MarketRoomRegistry {
  private counts = new Map<string, number>();
  private listeners = new Set<MarketRoomListener>();

  join(marketId: string): () => void {
    if (!marketId) return () => {};
    this.counts.set(marketId, (this.counts.get(marketId) ?? 0) + 1);
    if (this.counts.get(marketId) === 1) this.emit();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const next = (this.counts.get(marketId) ?? 0) - 1;
      if (next <= 0) {
        this.counts.delete(marketId);
        this.emit();
      } else {
        this.counts.set(marketId, next);
      }
    };
  }

  snapshot(): ReadonlySet<string> {
    return new Set(this.counts.keys());
  }

  subscribe(listener: MarketRoomListener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => { this.listeners.delete(listener); };
  }

  private emit() {
    const snap = this.snapshot();
    for (const l of this.listeners) l(snap);
  }
}

export const marketRoomRegistry = new MarketRoomRegistry();
