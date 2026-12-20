/**
 * Live agent pause state from AGENT_CONTROL_CHANGED broadcasts (#475).
 *
 * The backend has no public read for agent controls, so this store only knows
 * what was broadcast since this page connected. Unknown state is `null`, never
 * "active". One entry is kept per scope and merged at read time, as the
 * backend's pure merge does: an ALL pause overrides the scope rows, and an ALL
 * resume leaves a separate TRADER or MARKET_MAKER pause in place.
 */

import { useSyncExternalStore } from "react";
import type { AgentControlChangedEvent, AgentControlScope } from "./types";

export interface ControlState {
  paused: boolean;
  reason: string | null;
  /** Epoch ms the pause lifts at, or null when only an operator can resume it. */
  until: number | null;
  receivedAt: number;
}

export type AgentScope = Exclude<AgentControlScope, "ALL">;

/** setTimeout stores its delay as a signed 32-bit int. */
const MAX_TIMER_MS = 2 ** 31 - 1;

const states = new Map<AgentControlScope, ControlState>();
const timers = new Map<AgentControlScope, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of [...listeners]) fn();
}

function clearTimer(scope: AgentControlScope): void {
  const timer = timers.get(scope);
  if (timer !== undefined) clearTimeout(timer);
  timers.delete(scope);
}

/** Arms a timer that notifies subscribers once `until` has passed. Never arms a negative delay. */
function armExpiry(scope: AgentControlScope, until: number): void {
  clearTimer(scope);
  const delay = until - Date.now();
  if (delay <= 0) return;
  timers.set(
    scope,
    setTimeout(() => {
      timers.delete(scope);
      if (until > Date.now()) {
        // Delays above the timer limit are covered in steps.
        armExpiry(scope, until);
        return;
      }
      notify();
    }, Math.min(delay, MAX_TIMER_MS)),
  );
}

export function applyControlEvent(e: AgentControlChangedEvent, now = Date.now()): void {
  const parsedUntil = e.until === null ? null : Date.parse(e.until);
  const until = parsedUntil !== null && Number.isFinite(parsedUntil) ? parsedUntil : null;
  clearTimer(e.scope);
  states.set(e.scope, { paused: e.paused, reason: e.reason, until, receivedAt: now });
  if (e.paused && until !== null && until > now) armExpiry(e.scope, until);
  notify();
}

function activePause(state: ControlState | undefined, now: number): ControlState | null {
  if (!state || !state.paused) return null;
  if (state.until !== null && state.until <= now) return null;
  return state;
}

/**
 * The pause in effect for an agent scope, or null when it is not known to be
 * paused. ALL overrides the scope's own row. A pause whose `until` has passed
 * counts as resumed.
 */
export function effectivePause(scope: AgentScope, now = Date.now()): ControlState | null {
  return activePause(states.get("ALL"), now) ?? activePause(states.get(scope), now);
}

export function subscribeAgentControl(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Clears all state and timers. Subscribers are kept and notified. */
export function resetAgentControlStore(): void {
  for (const scope of [...timers.keys()]) clearTimer(scope);
  states.clear();
  notify();
}

const serverSnapshot = (): ControlState | null => null;

/** Live pause state for an agent scope since this page connected; null when unknown or not paused. */
export function useAgentControl(scope: AgentScope): ControlState | null {
  return useSyncExternalStore(subscribeAgentControl, () => effectivePause(scope), serverSnapshot);
}
