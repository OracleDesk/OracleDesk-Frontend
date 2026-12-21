export const DAY_MS = 24 * 60 * 60 * 1000;

export interface DailyPassSubscription {
  id: string;
  status: string;
  startsAt: string;
  endsAt: string;
}

export interface PassPaymentEvent {
  type: string;
  status?: string;
  createdAt: string;
  ledgerCloseTime?: string;
  ledger?: number;
}

export interface PassWindow {
  active: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
  source: "subscription" | "events" | "none";
}

export function derivePassWindow(
  input: {
    subscription?: DailyPassSubscription | null;
    events?: PassPaymentEvent[];
  },
  now = new Date(),
): PassWindow {
  if (input.subscription && input.subscription.status === "ACTIVE") {
    const startsAt = new Date(input.subscription.startsAt);
    const endsAt = new Date(input.subscription.endsAt);
    return {
      active: endsAt.getTime() > now.getTime(),
      startsAt,
      endsAt,
      source: "subscription",
    };
  }

  const confirmed = (input.events ?? [])
    .filter((e) => e.type === "DAILY_PASS" && e.status === "CONFIRMED")
    .sort((a, b) => {
      const ta = Date.parse(a.ledgerCloseTime ?? a.createdAt);
      const tb = Date.parse(b.ledgerCloseTime ?? b.createdAt);
      return ta - tb;
    });

  let latestStart: number | null = null;
  let latestEnd: number | null = null;

  for (const ev of confirmed) {
    const anchor = Date.parse(ev.ledgerCloseTime ?? ev.createdAt);
    const start = latestEnd !== null && latestEnd > anchor ? latestEnd : anchor;
    latestStart = start;
    latestEnd = start + DAY_MS;
  }

  if (latestStart === null || latestEnd === null) {
    return { active: false, startsAt: null, endsAt: null, source: "none" };
  }

  return {
    active: latestEnd > now.getTime(),
    startsAt: new Date(latestStart),
    endsAt: new Date(latestEnd),
    source: "events",
  };
}
