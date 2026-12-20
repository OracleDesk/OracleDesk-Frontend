import AgentProfilePageClient from "./page-client";

export const dynamic = "error";

export function generateStaticParams() {
  return [{ address: "fallback" }];
}

export default function AgentProfilePage() {
  return <AgentProfilePageClient />;
}
