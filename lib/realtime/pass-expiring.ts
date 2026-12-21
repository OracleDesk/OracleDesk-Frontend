export interface PassExpiringEvent {
  subscriptionId: string;
  expiresAt: string;
  ownerWallet?: string;
}

export interface PassExpiringInboxItem {
  id: string;
  kind: "pass-expiring";
  subscriptionId: string;
  expiresAt: string;
}

export function isPassExpiringEvent(payload: unknown): payload is PassExpiringEvent {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as Record<string, unknown>;
  const keys = Object.keys(record);
  const allowed = new Set(["subscriptionId", "expiresAt", "ownerWallet"]);
  if (keys.some((k) => !allowed.has(k))) return false;
  if (typeof record.subscriptionId !== "string" || record.subscriptionId.trim().length === 0) {
    return false;
  }
  if (typeof record.expiresAt !== "string" || Number.isNaN(Date.parse(record.expiresAt))) {
    return false;
  }
  if (record.ownerWallet !== undefined && typeof record.ownerWallet !== "string") {
    return false;
  }
  return true;
}

export function classifyPassExpiring(event: PassExpiringEvent): PassExpiringInboxItem {
  return {
    id: `pass-expiring:${event.subscriptionId}`,
    kind: "pass-expiring",
    subscriptionId: event.subscriptionId,
    expiresAt: event.expiresAt,
  };
}

export interface RenewalGuardInput {
  hasUnfinishedPayment: boolean;
  hasQueuedPass: boolean;
  hasRecentAttempt: boolean;
}

export function assertRenewalAllowed(input: RenewalGuardInput): void {
  if (input.hasUnfinishedPayment) {
    throw new Error("An unfinished daily-pass payment is already in progress.");
  }
  if (input.hasQueuedPass) {
    throw new Error("A renewal pass is already queued.");
  }
  if (input.hasRecentAttempt) {
    throw new Error("A renewal attempt was made recently; please wait.");
  }
}
