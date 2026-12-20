import { useSyncExternalStore } from "react";
import type { FreshnessState } from "@/lib/api/freshness";

const FRESH_HYSTERESIS_MS = 15_000;

let current: FreshnessState = { kind: "unknown", reason: "no freshness reported yet" };
let lastFreshAt: number | null = null;
let consecutiveFresh = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const fn of listeners) fn();
}

export function reportFreshness(next: FreshnessState, now: number = Date.now()): void {
  if (next.kind === "lagging") {
    // Switch to lagging immediately.
    consecutiveFresh = 0;
    lastFreshAt = null;
    current = next;
    emit();
    return;
  }
  if (next.kind === "fresh") {
    if (lastFreshAt === null) {
      consecutiveFresh = 1;
      lastFreshAt = now;
    } else if (now - lastFreshAt >= FRESH_HYSTERESIS_MS) {
      consecutiveFresh += 1;
      lastFreshAt = now;
    }
    if (current.kind !== "fresh" && consecutiveFresh >= 2) {
      current = { kind: "fresh" };
      emit();
    }
    return;
  }
  // unknown: report but never override a confirmed lagging.
  if (current.kind === "lagging") return;
  current = next;
  emit();
}

export function getIndexerFreshness(): FreshnessState {
  return current;
}

export function resetIndexerFreshness(): void {
  current = { kind: "unknown", reason: "no freshness reported yet" };
  lastFreshAt = null;
  consecutiveFresh = 0;
  emit();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useIndexerFreshness(): FreshnessState {
  return useSyncExternalStore(subscribe, getIndexerFreshness, getIndexerFreshness);
}
