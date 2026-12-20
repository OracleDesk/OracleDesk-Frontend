"use client";

import { createContext, useContext, useEffect, useEffectEvent, useMemo, useState, type ReactNode } from "react";
import { MotionConfig } from "framer-motion";
import { io, type Socket } from "socket.io-client";
import { useQueryClient } from "@tanstack/react-query";
import { API_URL, SESSION_MODE, getStoredToken, notifyAuthInvalid, onTokenRotated } from "@/lib/api/client";
import { isStoredTokenExpired } from "@/lib/api/auth";
import { useUserScope, useUserScopeStore } from "@/lib/query/scope";
import { createBatcher, type Batch } from "./batch";
import {
  isAgentControlChangedEvent,
  isCopyTradeConfirmedEvent,
  isMarketPricePayload,
  isPassExpiringEvent,
  isPaymentConfirmedEvent,
  isPositionExitedEvent,
  redactPayloadForLog,
  type PassExpiringEvent,
  type PrivateListenerEvent,
  type PrivateRealtimeEvent,
  type RealtimeEvent,
} from "./types";
import { applyControlEvent } from "./agent-control-store";
import { marketPriceStore, type ProvisionalPrice } from "./market-price-store";
import { marketRoomRegistry } from "./market-rooms";
import { routePrivateRealtimeEvent, type ScopeTicket } from "./private-events";
import { parseReasoningPublished, parseTradeExecuted } from "@/lib/validation/events";
import { REALTIME_CHANNEL, REALTIME_LEADER_LOCK, runWhileLeader, type RelayMessage } from "./leader";
import { realtimeTelemetry, recordAccepted, recordDropped } from "./telemetry";
import { patchMarketListPrices } from "./market-list-sync";
import { userKeys } from "@/lib/query/keys";

const RELAY_EVENTS = ["TRADE_EXECUTED", "REASONING_PUBLISHED"] as const;
type RelayEventName = (typeof RELAY_EVENTS)[number];

type Listener = (batch: Batch<RealtimeEvent>) => void;
type PrivateListener = (event: PrivateListenerEvent, ownerWallet: string) => void;

const Context = createContext<Set<Listener> | null>(null);
const PrivateContext = createContext<Set<PrivateListener> | null>(null);
const PassExpiringContext = createContext<PassExpiringEvent | null>(null);

/** Honest socket state, surfaced so the navbar can stop guessing. */
export type SocketStatus = "connected" | "reconnecting" | "offline" | "unknown";
const StatusContext = createContext<SocketStatus>("unknown");

export type SocketFactory = (url: string, opts?: Record<string, unknown>) => Socket;

const AUTH_REJECT_CODES = new Set(["INVALID_TOKEN", "TOKEN_EXPIRED"]);

function extractConnectErrorCode(err: unknown): string | null {
  if (!err || typeof err !== "object") return null;
  const data = (err as { data?: unknown }).data;
  if (data && typeof data === "object" && typeof (data as { code?: unknown }).code === "string") {
    return (data as { code: string }).code;
  }
  return null;
}

export interface RealtimeProviderProps {
  children: ReactNode;
  /** Injectable socket.io client factory for tests. Defaults to `io`. */
  socketFactory?: SocketFactory;
}

export function RealtimeProvider({ children, socketFactory = io as unknown as SocketFactory }: RealtimeProviderProps) {
  const [listeners] = useState(() => new Set<Listener>());
  const [privateListeners] = useState(() => new Set<PrivateListener>());
  const [status, setStatus] = useState<SocketStatus>("unknown");
  const [passExpiring, setPassExpiring] = useState<PassExpiringEvent | null>(null);
  const [socketAuthenticated, setSocketAuthenticated] = useState(false);
  const queryClient = useQueryClient();

  const scope = useUserScope();
  const scopeStore = useUserScopeStore();

  // Clear identity-scoped pass-expiring banner whenever the wallet or session changes.
  useEffect(() => {
    setPassExpiring(null);
  }, [scope.wallet, scope.sessionId]);

  // Reset counters when wallet/session scope changes (not on reconnect).
  useEffect(() => {
    realtimeTelemetry.resetForScope();
    setSocketAuthenticated(false);
  }, [scope.wallet, scope.sessionId]);

  const moveTo = (next: SocketStatus, reason?: string) => {
    setStatus((prev) => {
      if (prev === next) return prev;
      realtimeTelemetry.transition({ from: prev, to: next, at: Date.now(), reason });
      return next;
    });
  };
  const moveToRef = useEffectEvent(moveTo);

  useEffect(() => {
    // One scheduler for both public event kinds: mixed bursts commit once per frame.
    const batcher = createBatcher<RealtimeEvent>();
    const stop = batcher.subscribe((batch) => {
      if (batch.overflow > 0) {
        realtimeTelemetry.record((c) => {
          c.batchOverflow += batch.overflow;
        });
      }
      for (const listener of listeners) listener(batch);
    });
    const visibility = () => batcher.setPaused(document.hidden);
    visibility();
    document.addEventListener("visibilitychange", visibility);

    const baseUrl = API_URL.replace(/\/api\/v1\/?$/, "");
    let disposed = false;
    let activeSocket: Socket | null = null;
    // Track whether the current connection is authenticated for this scope.
    let connectionAuthenticated = false;

    const createScopeTicket = (): ScopeTicket => {
      if (scopeStore) return scopeStore.capture(scope);
      const controller = new AbortController();
      return {
        signal: controller.signal,
        assertCurrent: () => {
          if (disposed) throw new Error("RealtimeProvider disposed");
        },
      };
    };

    const connectSocket = (allowAuth: boolean) => {
      if (disposed) return;
      if (activeSocket) {
        activeSocket.disconnect();
        activeSocket = null;
      }

      const hasSession = Boolean(scope.wallet && scope.sessionId);
      const token = allowAuth && hasSession ? getStoredToken() : null;
      const tokenUsable = Boolean(token) && !isStoredTokenExpired();
      const useCookieAuth = allowAuth && hasSession && SESSION_MODE === "cookie";
      const wantAuth = useCookieAuth || tokenUsable;

      // Never place the JWT in the URL or query string; use Socket.IO `auth.token` only.
      const opts: Record<string, unknown> = {};
      if (tokenUsable && token) {
        opts.auth = { token };
      }
      if (SESSION_MODE === "cookie") {
        opts.withCredentials = true;
      }

      const ticket = createScopeTicket();
      connectionAuthenticated = wantAuth;
      const connWallet = scope.wallet;
      const connSessionId = scope.sessionId;
      const connToken = token;

      const socket = socketFactory(baseUrl, Object.keys(opts).length > 0 ? opts : undefined);
      activeSocket = socket;

      const isCurrentConnection = () => {
        if (disposed || activeSocket !== socket) return false;
        try {
          ticket.assertCurrent();
          return true;
        } catch {
          return false;
        }
      };

      const onConnect = () => {
        if (activeSocket === socket && !disposed) {
          moveToRef("connected");
          setSocketAuthenticated(connectionAuthenticated);
          realtimeTelemetry.record((c) => {
            c.connects += 1;
          });
        }
        if (activeSocket !== socket || disposed) return;
        const joined = (socket as Socket & { __joinedMarkets?: Set<string> }).__joinedMarkets ?? new Set<string>();
        (socket as Socket & { __joinedMarkets?: Set<string> }).__joinedMarkets = joined;
        for (const id of marketRoomRegistry.snapshot()) {
          socket.emit("subscribe_market", { onChainMarketId: id });
          joined.add(id);
        }
      };
      const onDisconnect = (_reason: string) => {
        if (activeSocket === socket && !disposed) {
          moveToRef("reconnecting");
          realtimeTelemetry.record((c) => {
            const reason = _reason || "unknown";
            c.disconnects[reason] = (c.disconnects[reason] ?? 0) + 1;
          });
        }
      };
      const onReconnectAttempt = () => {
        if (activeSocket === socket && !disposed) {
          moveToRef("reconnecting");
          realtimeTelemetry.record((c) => {
            c.reconnectAttempts += 1;
          });
        }
      };
      const onConnectError = (err: unknown) => {
        if (activeSocket !== socket || disposed) return;
        const code = extractConnectErrorCode(err);
        realtimeTelemetry.record((c) => {
          const key = code ?? "network";
          c.connectErrors[key] = (c.connectErrors[key] ?? 0) + 1;
        });
        if (wantAuth && code && AUTH_REJECT_CODES.has(code)) {
          // Backend rejected the token on handshake: flag stale session through
          // existing onAuthInvalid path and fall back to an anonymous connection
          // so public events continue without reconnect-looping on a dead token.
          connectionAuthenticated = false;
          setSocketAuthenticated(false);
          realtimeTelemetry.record((c) => {
            c.authRejects += 1;
            c.anonymousFallbacks += 1;
          });
          notifyAuthInvalid(connSessionId, connToken);
          connectSocket(false);
          return;
        }
        moveToRef("offline");
      };

      socket.on("connect", onConnect);
      socket.on("disconnect", onDisconnect);
      socket.on("connect_error", onConnectError);
      socket.io?.on?.("reconnect_attempt", onReconnectAttempt);

      // Public events
      socket.on("TRADE_EXECUTED", (payload: unknown) => {
        if (activeSocket !== socket || disposed) return;
        const event = parseTradeExecuted(payload);
        if (event) {
          recordAccepted("TRADE_EXECUTED");
          batcher.push({ type: "TRADE_EXECUTED", payload: event, receivedAt: Date.now() });
          // Patch list prices only when this market has no healthy price stream.
          if (!marketPriceStore.isStreamHealthy(event.onChainMarketId)) {
            patchMarketListPrices(queryClient, {
              onChainMarketId: event.onChainMarketId,
              priceYesBps: event.priceYesBps,
              ledger: event.ledger,
            });
          }
        } else {
          recordDropped("TRADE_EXECUTED");
          console.debug("[realtime] dropped invalid TRADE_EXECUTED payload");
        }
      });
      socket.on("REASONING_PUBLISHED", (payload: unknown) => {
        if (activeSocket !== socket || disposed) return;
        const event = parseReasoningPublished(payload);
        if (event) {
          recordAccepted("REASONING_PUBLISHED");
          batcher.push({ type: "REASONING_PUBLISHED", payload: event, receivedAt: Date.now() });
        } else {
          recordDropped("REASONING_PUBLISHED");
          console.debug("[realtime] dropped invalid REASONING_PUBLISHED payload");
        }
      });
      socket.on("MARKET_PRICE", (payload: unknown) => {
        if (activeSocket !== socket || disposed) return;
        if (isMarketPricePayload(payload)) {
          recordAccepted("MARKET_PRICE");
          const applied = marketPriceStore.applyTick(payload);
          if (applied) {
            patchMarketListPrices(queryClient, {
              onChainMarketId: payload.onChainMarketId,
              priceYesBps: payload.priceYesBps,
              ledger: payload.ledger,
            });
          }
        } else {
          recordDropped("MARKET_PRICE");
          console.debug("[realtime] dropped invalid MARKET_PRICE payload");
        }
      });

      // Listen-only: count, do not change app behavior.
      socket.on("RESYNC_REQUIRED", () => {
        if (activeSocket !== socket || disposed) return;
        recordAccepted("RESYNC_REQUIRED");
      });
      socket.on("CATCHUP_COMPLETE", () => {
        if (activeSocket !== socket || disposed) return;
        recordAccepted("CATCHUP_COMPLETE");
      });

      // Public broadcast (#475): handled on every connection, authenticated or not.
      socket.on("AGENT_CONTROL_CHANGED", (payload: unknown) => {
        if (activeSocket !== socket || disposed) return;
        if (!isAgentControlChangedEvent(payload)) {
          recordDropped("AGENT_CONTROL_CHANGED");
          console.debug("[realtime] dropped invalid AGENT_CONTROL_CHANGED payload");
          return;
        }
        recordAccepted("AGENT_CONTROL_CHANGED");
        applyControlEvent(payload);
      });

      const reauthenticateSocket = (nextToken: string, fallbackToSignOut: boolean) => {
        socket.emit("reauth", { token: nextToken }, (ack?: { ok?: boolean }) => {
          if (activeSocket !== socket || disposed) return;
          if (ack?.ok) {
            connToken = nextToken;
            connectionAuthenticated = true;
            setSocketAuthenticated(true);
            return;
          }
          if (fallbackToSignOut) {
            notifyAuthInvalid(connSessionId, connToken);
          }
        });
      };

      const offTokenRotated = onTokenRotated(() => {
        if (activeSocket !== socket || disposed) return;
        const nextToken = getStoredToken();
        if (!nextToken || nextToken === connToken || isStoredTokenExpired()) return;
        if (socket.connected) {
          reauthenticateSocket(nextToken, false);
        } else {
          connToken = nextToken;
        }
      });

      // Server-side session expiry: re-authenticate if a rotated token is already available,
      // otherwise fall back to notifyAuthInvalid.
      socket.on("SESSION_EXPIRED", () => {
        if (activeSocket !== socket || disposed) return;
        connectionAuthenticated = false;
        setSocketAuthenticated(false);
        recordAccepted("SESSION_EXPIRED");
        setPassExpiring(null);

        const nextToken = getStoredToken();
        if (nextToken && nextToken !== connToken && !isStoredTokenExpired()) {
          reauthenticateSocket(nextToken, true);
          return;
        }
        notifyAuthInvalid(connSessionId, connToken);
      });
      void offTokenRotated;

      // Private events (attributed strictly by connection identity + scope epoch)
      const handlePrivate = (event: PrivateRealtimeEvent) => {
        if (!connectionAuthenticated || !connWallet || !isCurrentConnection()) return;
        void routePrivateRealtimeEvent(event, {
          scope,
          ticket,
          onPerTraceConfirmed: () => {
            if (isCurrentConnection()) void queryClient.invalidateQueries({ queryKey: userKeys.root(scope) });
          },
          onPassExpiring: (ev) => {
            if (!isCurrentConnection()) return;
            setPassExpiring(ev.payload);
          },
        }).then(() => {
          if (!isCurrentConnection()) return;
          for (const listener of privateListeners) listener(event, connWallet);
        });
      };

      socket.on("COPY_TRADE_CONFIRMED", (payload: unknown) => {
        if (!connectionAuthenticated || !isCurrentConnection()) return;
        if (!isCopyTradeConfirmedEvent(payload)) {
          recordDropped("COPY_TRADE_CONFIRMED");
          console.warn("[realtime] dropped invalid COPY_TRADE_CONFIRMED payload", redactPayloadForLog(payload));
          return;
        }
        recordAccepted("COPY_TRADE_CONFIRMED");
        handlePrivate({ type: "COPY_TRADE_CONFIRMED", payload, receivedAt: Date.now() });
      });

      socket.on("PAYMENT_CONFIRMED", (payload: unknown) => {
        if (!connectionAuthenticated || !isCurrentConnection()) return;
        if (!isPaymentConfirmedEvent(payload)) {
          recordDropped("PAYMENT_CONFIRMED");
          console.warn("[realtime] dropped invalid PAYMENT_CONFIRMED payload", redactPayloadForLog(payload));
          return;
        }
        recordAccepted("PAYMENT_CONFIRMED");
        handlePrivate({ type: "PAYMENT_CONFIRMED", payload: { ...payload, txHash: payload.txHash.toLowerCase() }, receivedAt: Date.now() });
      });

      socket.on("PASS_EXPIRING", (payload: unknown) => {
        if (!connectionAuthenticated || !isCurrentConnection()) return;
        if (!isPassExpiringEvent(payload)) {
          recordDropped("PASS_EXPIRING");
          console.warn("[realtime] dropped invalid PASS_EXPIRING payload", redactPayloadForLog(payload));
          return;
        }
        recordAccepted("PASS_EXPIRING");
        handlePrivate({ type: "PASS_EXPIRING", payload, receivedAt: Date.now() });
      });

      socket.on("POSITION_EXITED", (payload: unknown) => {
        if (!connectionAuthenticated || !isCurrentConnection()) return;
        if (!isPositionExitedEvent(payload)) {
          recordDropped("POSITION_EXITED");
          console.warn("[realtime] dropped invalid POSITION_EXITED payload", redactPayloadForLog(payload));
          return;
        }
        recordAccepted("POSITION_EXITED");
        handlePrivate({ type: "POSITION_EXITED", payload, receivedAt: Date.now() });
      });
    };

    connectSocket(true);

    const syncRooms = (next: ReadonlySet<string>) => {
      const socket = activeSocket;
      if (!socket || disposed) return;
      const joined = (activeSocket as Socket & { __joinedMarkets?: Set<string> }).__joinedMarkets ?? new Set<string>();
      (activeSocket as Socket & { __joinedMarkets?: Set<string> }).__joinedMarkets = joined;
      for (const id of joined) {
        if (!next.has(id)) {
          socket.emit("unsubscribe_market", { onChainMarketId: id });
          joined.delete(id);
        }
      }
      for (const id of next) {
        if (!joined.has(id)) {
          socket.emit("subscribe_market", { onChainMarketId: id });
          joined.add(id);
        }
      }
    };
    const offRooms = marketRoomRegistry.subscribe(syncRooms);

    return () => {
      disposed = true;
      offRooms();
      connectionAuthenticated = false;
      activeSocket?.disconnect();
      activeSocket = null;
      stop();
      batcher.dispose();
      marketPriceStore.dispose();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [listeners, privateListeners, scope, scopeStore, socketFactory, queryClient, moveToRef]);

  return (
    <Context.Provider value={listeners}>
      <PrivateContext.Provider value={privateListeners}>
        <PassExpiringContext.Provider value={passExpiring}>
          <StatusContext.Provider value={status}>
            <AuthStateContext.Provider value={socketAuthenticated}>
              <MotionConfig reducedMotion="user">{children}</MotionConfig>
            </AuthStateContext.Provider>
          </StatusContext.Provider>
        </PassExpiringContext.Provider>
      </PrivateContext.Provider>
    </Context.Provider>
  );
}

const AuthStateContext = createContext<boolean>(false);

export function useRealtimeAuthState(): boolean {
  return useContext(AuthStateContext);
}

export function useRealtimeStatus(): SocketStatus {
  return useContext(StatusContext);
}

/** Latest PASS_EXPIRING hint for the currently authenticated identity, or null. */
export function usePassExpiringHint(): PassExpiringEvent | null {
  return useContext(PassExpiringContext);
}

export function usePrivateRealtimeEvents(handler: PrivateListener) {
  const listeners = useContext(PrivateContext);
  const onEvent = useEffectEvent(handler);
  useEffect(() => {
    if (!listeners) return;
    const listener: PrivateListener = (event, ownerWallet) => onEvent(event, ownerWallet);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [listeners]);
}

export function useProvisionalPrice(onChainMarketId: string | null | undefined): ProvisionalPrice | null {
  const [provisional, setProvisional] = useState<ProvisionalPrice | null>(() => {
    return onChainMarketId ? marketPriceStore.getProvisionalPrice(onChainMarketId) ?? null : null;
  });

  useEffect(() => {
    if (!onChainMarketId) {
      setProvisional(null);
      return;
    }
    setProvisional(marketPriceStore.getProvisionalPrice(onChainMarketId) ?? null);
    const unsub = marketPriceStore.subscribePrice((updated) => {
      if (updated.onChainMarketId === onChainMarketId) {
        setProvisional(updated);
      }
    });
    return unsub;
  }, [onChainMarketId]);

  return provisional;
}

export function useRealtimeBatch(handler: Listener) {
  const listeners = useContext(Context);
  const onBatch = useEffectEvent(handler);
  useEffect(() => {
    if (!listeners) throw new Error("RealtimeProvider is missing");
    const listener: Listener = (batch) => onBatch(batch);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [listeners]);
}
