export interface PremiumDeviceEvictedEvent {
  deviceId: string;
  label: string | null;
  ownerWallet?: string;
}

export function isPremiumDeviceEvictedEvent(
  payload: unknown
): payload is PremiumDeviceEvictedEvent {
  if (!payload || typeof payload !== "object") return false;
  const record = payload as Record<string, unknown>;
  const allowed = new Set(["deviceId", "label", "ownerWallet"]);
  if (Object.keys(record).some((k) => !allowed.has(k))) return false;
  if (typeof record.deviceId !== "string" || record.deviceId.length === 0) return false;
  if (record.label !== null && (typeof record.label !== "string" || record.label.length > 64)) {
    return false;
  }
  if (record.ownerWallet !== undefined && typeof record.ownerWallet !== "string") {
    return false;
  }
  return true;
}
