import { NETWORK_LABEL } from "@/lib/stellar/config";

export type RealtimeEventName =
  | "TRADE_EXECUTED"
  | "REASONING_PUBLISHED"
  | "MARKET_PRICE"
  | "COPY_TRADE_CONFIRMED"
  | "PAYMENT_CONFIRMED"
  | "PASS_EXPIRING"
  | "POSITION_EXITED"
  | "AGENT_CONTROL_CHANGED"
  | "SESSION_EXPIRED"
  | "RESYNC_REQUIRED"
  | "CATCHUP_COMPLETE";

const PRIVATE_EVENTS: ReadonlySet<RealtimeEventName> = new Set([
  "COPY_TRADE_CONFIRMED",
  "PAYMENT_CONFIRMED",
  "PASS_EXPIRING",
  "POSITION_EXITED",
]);

export interface RealtimeCounters {
  connects: number;
  disconnects: Record<string, number>;
  reconnectAttempts: number;
  connectErrors: Record<string, number>;
  authRejects: number;
  anonymousFallbacks: number;
  accepted: Partial<Record<RealtimeEventName, number>>;
  dropped: Partial<Record<RealtimeEventName, number>>;
  batchOverflow: number;
  /** Public events only — private events never carry timestamps. */
  lastEventAt: Partial<Record<RealtimeEventName, number>>;
}

export interface Transition {
  from: string;
  to: string;
  at: number;
  reason?: string;
}

function emptyCounters(): RealtimeCounters {
  return {
    connects: 0,
    disconnects: {},
    reconnectAttempts: 0,
    connectErrors: {},
    authRejects: 0,
    anonymousFallbacks: 0,
    accepted: {},
    dropped: {},
    batchOverflow: 0,
    lastEventAt: {},
  };
}

function bump(map: Record<string, number>, key: string, cap = 10): void {
  if (!(key in map) && Object.keys(map).length >= cap) {
    map.other = (map.other ?? 0) + 1;
    return;
  }
  map[key] = (map[key] ?? 0) + 1;
}

class RealtimeTelemetry {
  private byNetwork = new Map<string, RealtimeCounters>();
  private transitions: Transition[] = [];
  private since = Date.now();
  private version = 0;
  private cached: { since: number; networks: Record<string, RealtimeCounters>; transitions: Transition[] } | null = null;
  private listeners = new Set<() => void>();
  private pendingNotify = false;

  private networkKey(network = NETWORK_LABEL): string {
    return network || "custom";
  }

  private counters(network = NETWORK_LABEL): RealtimeCounters {
    const key = this.networkKey(network);
    let c = this.byNetwork.get(key);
    if (!c) {
      c = emptyCounters();
      this.byNetwork.set(key, c);
    }
    return c;
  }

  record(fn: (c: RealtimeCounters) => void, network = NETWORK_LABEL): void {
    fn(this.counters(network));
    this.version++;
    this.cached = null;
    this.scheduleNotify();
  }

  transition(t: Transition): void {
    this.transitions.push(t);
    if (this.transitions.length > 25) this.transitions.shift();
    this.version++;
    this.cached = null;
    this.scheduleNotify();
  }

  resetForScope(): void {
    this.byNetwork.clear();
    this.transitions = [];
    this.since = Date.now();
    this.version++;
    this.cached = null;
    this.scheduleNotify();
  }

  snapshot(): { since: number; networks: Record<string, RealtimeCounters>; transitions: Transition[] } {
    if (this.cached) return this.cached;
    const networks: Record<string, RealtimeCounters> = {};
    for (const key of [...this.byNetwork.keys()].sort()) {
      const c = this.byNetwork.get(key)!;
      networks[key] = {
        ...c,
        disconnects: { ...c.disconnects },
        connectErrors: { ...c.connectErrors },
        accepted: { ...c.accepted },
        dropped: { ...c.dropped },
        lastEventAt: { ...c.lastEventAt },
      };
    }
    this.cached = {
      since: this.since,
      networks,
      transitions: this.transitions.map((t) => ({ ...t })),
    };
    return this.cached;
  }

  subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  private scheduleNotify(): void {
    if (this.pendingNotify) return;
    this.pendingNotify = true;
    const flush = () => {
      this.pendingNotify = false;
      for (const cb of this.listeners) cb();
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(flush);
    else setTimeout(flush, 16);
  }
}

export const realtimeTelemetry = new RealtimeTelemetry();

export function recordAccepted(name: RealtimeEventName): void {
  realtimeTelemetry.record((c) => {
    c.accepted[name] = (c.accepted[name] ?? 0) + 1;
    if (!PRIVATE_EVENTS.has(name)) c.lastEventAt[name] = Date.now();
  });
}

export function recordDropped(name: RealtimeEventName): void {
  realtimeTelemetry.record((c) => {
    c.dropped[name] = (c.dropped[name] ?? 0) + 1;
  });
}
