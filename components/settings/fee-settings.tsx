"use client";

import { useSettings } from "@/lib/settings/useSettings";
import { FEE_CAP_LIMITS, type FeeTier } from "@/lib/settings/settings";

const TIER_LABEL: Record<FeeTier, string> = {
  economy: "Economy (p50)",
  standard: "Standard (p70)",
  priority: "Priority (p95)",
};

export function FeeSettings({ address }: { address: string | null | undefined }) {
  const { settings, update } = useSettings(address);
  const { tier, maxInclusionFeeStroops } = settings.fees;

  return (
    <div className="space-y-6">
      <fieldset className="space-y-2">
        <legend className="text-sm font-bold mb-2">Inclusion fee tier</legend>
        {(Object.keys(TIER_LABEL) as FeeTier[]).map((option) => (
          <label key={option} className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              name="fee-tier"
              value={option}
              checked={tier === option}
              onChange={() => update((current) => ({ ...current, fees: { ...current.fees, tier: option } }))}
              className="mt-1"
            />
            <span>{TIER_LABEL[option]}</span>
          </label>
        ))}
      </fieldset>

      <label className="flex flex-col gap-1 text-sm">
        <span className="font-bold">Maximum inclusion fee (stroops)</span>
        <input
          type="number"
          min={FEE_CAP_LIMITS.min}
          max={FEE_CAP_LIMITS.max}
          step={1}
          value={maxInclusionFeeStroops}
          onChange={(event) => {
            const parsed = Number(event.target.value);
            if (!Number.isInteger(parsed) || parsed < FEE_CAP_LIMITS.min || parsed > FEE_CAP_LIMITS.max) return;
            update((current) => ({ ...current, fees: { ...current.fees, maxInclusionFeeStroops: parsed } }));
          }}
          className="rounded border border-outline-variant bg-surface px-3 py-2 font-data-mono"
        />
        <span className="text-xs text-on-surface-variant">
          Between {FEE_CAP_LIMITS.min} and {FEE_CAP_LIMITS.max} stroops. {maxInclusionFeeStroops} stroops is {(maxInclusionFeeStroops / 10_000_000).toFixed(4)} XLM.
        </span>
      </label>
    </div>
  );
}
