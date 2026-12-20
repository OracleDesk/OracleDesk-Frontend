import { z } from "zod";

export const MAX_DEVICE_LABEL_LENGTH = 64;

const isoDatetime = z.string().datetime({ offset: true });

export const PremiumDeviceSchema = z.object({
  id: z.string().min(1),
  label: z.string().nullable(),
  lastSeenAt: isoDatetime,
  createdAt: isoDatetime,
  revokedAt: isoDatetime.nullable(),
  revokeReason: z.string().nullable(),
});

export type PremiumDevice = z.infer<typeof PremiumDeviceSchema>;

const DeviceListEnvelopeSchema = z.object({
  success: z.literal(true),
  data: z.array(PremiumDeviceSchema),
});

export function sanitizeDeviceLabel(raw: string): string {
  const withoutBidi = raw.replace(/[\u202A-\u202E\u2066-\u2069]/g, "");
  const trimmed = withoutBidi.trim().slice(0, MAX_DEVICE_LABEL_LENGTH);
  if (trimmed.length === 0) {
    throw new Error("Device label cannot be empty.");
  }
  return trimmed;
}

export async function listPremiumDevices(
  fetcher: typeof fetch = fetch
): Promise<PremiumDevice[]> {
  const res = await fetcher("/account/devices", { method: "GET" });
  const json = await res.json();
  const parsed = DeviceListEnvelopeSchema.parse(json);
  return parsed.data;
}

export async function renamePremiumDevice(
  deviceId: string,
  label: string,
  fetcher: typeof fetch = fetch
): Promise<void> {
  const cleanLabel = sanitizeDeviceLabel(label);
  await fetcher(`/account/devices/${encodeURIComponent(deviceId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ label: cleanLabel }),
  });
}

export async function revokePremiumDevice(
  deviceId: string,
  fetcher: typeof fetch = fetch
): Promise<void> {
  await fetcher(`/account/devices/${encodeURIComponent(deviceId)}`, {
    method: "DELETE",
  });
}
