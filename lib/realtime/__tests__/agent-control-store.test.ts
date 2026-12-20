import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyControlEvent,
  effectivePause,
  resetAgentControlStore,
  subscribeAgentControl,
} from "../agent-control-store";

const NOW = Date.UTC(2026, 9, 21, 10, 0, 0);
const TEN_MINUTES = 10 * 60_000;

describe("agent-control store (#475)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    resetAgentControlStore();
  });

  afterEach(() => {
    resetAgentControlStore();
    vi.useRealTimers();
  });

  it("returns null while no broadcast has been seen", () => {
    expect(effectivePause("TRADER")).toBeNull();
    expect(effectivePause("MARKET_MAKER")).toBeNull();
  });

  it("expires a TRADER pause at until and notifies subscribers", () => {
    const listener = vi.fn();
    const off = subscribeAgentControl(listener);
    applyControlEvent({ scope: "TRADER", paused: true, reason: "drawdown", until: new Date(NOW + TEN_MINUTES).toISOString() });

    expect(effectivePause("TRADER")).toMatchObject({ paused: true, reason: "drawdown", until: NOW + TEN_MINUTES });
    expect(effectivePause("MARKET_MAKER")).toBeNull();
    listener.mockClear();

    vi.advanceTimersByTime(TEN_MINUTES);
    expect(effectivePause("TRADER")).toBeNull();
    expect(listener).toHaveBeenCalledTimes(1);
    off();
  });

  it("treats a pause whose until already passed as resumed and arms no timer", () => {
    applyControlEvent({ scope: "TRADER", paused: true, reason: "late", until: new Date(NOW - 1_000).toISOString() });
    expect(effectivePause("TRADER")).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a pause with until null until a resume arrives", () => {
    applyControlEvent({ scope: "TRADER", paused: true, reason: "operator", until: null });
    vi.advanceTimersByTime(7 * 24 * 60 * 60_000);
    expect(effectivePause("TRADER")).not.toBeNull();
    applyControlEvent({ scope: "TRADER", paused: false, reason: null, until: null });
    expect(effectivePause("TRADER")).toBeNull();
  });

  it("lets ALL paused override TRADER resumed", () => {
    applyControlEvent({ scope: "TRADER", paused: false, reason: null, until: null });
    applyControlEvent({ scope: "ALL", paused: true, reason: "chain pause", until: null });
    expect(effectivePause("TRADER")).toMatchObject({ reason: "chain pause" });
    expect(effectivePause("MARKET_MAKER")).toMatchObject({ reason: "chain pause" });
  });

  it("leaves a TRADER pause in place when ALL resumes", () => {
    applyControlEvent({ scope: "TRADER", paused: true, reason: "drawdown", until: null });
    applyControlEvent({ scope: "ALL", paused: true, reason: "chain pause", until: null });
    applyControlEvent({ scope: "ALL", paused: false, reason: null, until: null });
    expect(effectivePause("TRADER")).toMatchObject({ reason: "drawdown" });
    expect(effectivePause("MARKET_MAKER")).toBeNull();
  });

  it("returns a stable snapshot while state is unchanged", () => {
    applyControlEvent({ scope: "TRADER", paused: true, reason: "drawdown", until: null });
    expect(effectivePause("TRADER")).toBe(effectivePause("TRADER"));
  });
});
