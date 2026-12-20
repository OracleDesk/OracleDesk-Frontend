import MarketTradesPageClient from "./page-client";

export const dynamic = "error";

export function generateStaticParams() {
  return [{ id: "fallback" }];
}

export default function MarketTradesPage() {
  return <MarketTradesPageClient />;
}
