import type { ControlState } from "@/lib/realtime/agent-control-store";

/**
 * Live agent status, not history: it reflects AGENT_CONTROL_CHANGED broadcasts
 * received since this page connected (#475).
 */
export function AgentPausedBanner({ pause }: { pause: ControlState }) {
  const until = pause.until !== null ? new Date(pause.until).toLocaleString() : "an operator resumes it";
  return (
    <div className="border-b border-error/20 bg-error-container/10 px-6 py-4 text-sm text-error" role="alert" data-testid="agent-paused-banner">
      <span className="font-label-caps text-label-caps block mb-1">Live status</span>
      {pause.reason ? <>The trading agent is paused: {pause.reason}.</> : <>The trading agent is paused.</>}{" "}
      Copying is disabled until {until}.
    </div>
  );
}
