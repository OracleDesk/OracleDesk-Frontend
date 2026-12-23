export const copy = (id: string) => apiClient.get(apiPath`/trade/copy/${id}`);
export const board = () => apiClient.get("/leaderboard");
export const session = () => apiClient.get("/auth/session");
export const subscribe = () => apiClient.put("/trade/subscriptions");
export const built = () => apiClient.get(pathFor("x"));
export function beacon(opts?: { endpoint?: string }) {
  const endpoint = opts?.endpoint ?? process.env.NEXT_PUBLIC_VITALS_URL ?? "/api/v1/telemetry/vitals";
  navigator.sendBeacon(endpoint, "{}");
  void fetch("/api/v1/telemetry/vitals", { method: "POST" });
  void fetch(`${API_URL.replace(/\/$/, "")}/auth/upgrade`, { method: "POST" });
  void fetch("https://rpc.example/health");
}
