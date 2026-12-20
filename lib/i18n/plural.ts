/**
 * CLDR plural rules read n, i (integer digits), v/f (visible fraction digits) and,
 * for some languages, whether n is a multiple of 1e6. Number(bigint) is exact only
 * up to 2^53, so keep i mod 1e6 and a magnitude marker, and keep a fraction when present.
 */
export function pluralOperand(value: bigint, decimals = 0): number {
  const unit = 10n ** BigInt(decimals);
  const neg = value < 0n;
  const abs = neg ? -value : value;
  const int = abs / unit;
  const frac = abs % unit;
  const low = Number(int % 1_000_000n);
  const base = int >= 1_000_000n ? 1_000_000 + low : low; // keeps mod 10/100 and the ≥1e6 branch
  const withFrac = frac === 0n ? base : base + 0.5; // any visible fraction selects the "fraction" branch
  return neg ? -withFrac : withFrac;
}
