import type { xdr } from "@stellar/stellar-sdk";

import type { ContractKey } from "./contract-check";

let fingerprintSource: (contract: ContractKey) => string | undefined = () => undefined;

export function setSpecFingerprintSource(source: typeof fingerprintSource): void {
  fingerprintSource = source;
}

export function deployedSpecFingerprint(contract: ContractKey): string | undefined {
  return fingerprintSource(contract);
}

const tables = new Map<string, ReadonlyMap<number, string>>();

export function rememberSpecErrors(fingerprint: string, spec: readonly xdr.ScSpecEntry[]): void {
  const errors = new Map<number, string>();
  const ambiguous = new Set<number>();
  for (const entry of spec) {
    if (entry.switch().name !== "scSpecEntryUdtErrorEnumV0") continue;
    for (const item of (entry.value() as xdr.ScSpecUdtErrorEnumV0).cases()) {
      const code = item.value();
      const name = item.name().toString();
      if (errors.has(code) && errors.get(code) !== name) ambiguous.add(code);
      errors.set(code, name);
    }
  }
  for (const code of ambiguous) errors.delete(code);
  tables.set(fingerprint, errors);
}

export function specErrorTable(fingerprint: string): ReadonlyMap<number, string> | undefined {
  return tables.get(fingerprint);
}
