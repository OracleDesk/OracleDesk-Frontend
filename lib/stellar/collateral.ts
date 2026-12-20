import type { Config } from "./generated/market-core";
import { marketCore, token } from "./clients";
import { CONTRACTS, NETWORK_PASSPHRASE } from "./config";
import { UserFacingError } from "./errors";
import { simulated } from "./tx";

export interface CollateralUnit {
  contractId: string;
  decimals: number;
  symbol: string;
  source: "chain" | "bundle";
}

export class CollateralMismatchError extends UserFacingError {
  constructor(contractId: string, decimals?: number) {
    super({
      kind: "contract",
      errorCode: "kind.contract",
      code: "CollateralMismatch",
      contract: "marketCore",
      message: "The market's collateral token does not match this app's configuration.",
    });
    this.name = "CollateralMismatchError";
    this.contractId = contractId;
    this.decimals = decimals;
  }

  readonly contractId: string;
  readonly decimals?: number;
}

const cache = new Map<string, Promise<CollateralUnit>>();

function mismatch(contractId: string, decimals?: number): CollateralMismatchError {
  return new CollateralMismatchError(contractId, decimals);
}

export function loadCollateralUnit(): Promise<CollateralUnit> {
  const cacheKey = `${NETWORK_PASSPHRASE}:${CONTRACTS.marketCore}`;
  const current = cache.get(cacheKey);
  if (current) return current;

  const loading = (async () => {
    const config = simulated<Config>(await marketCore().get_config());
    if (config.collateral !== CONTRACTS.usdc) throw mismatch(config.collateral);

    const decimals = simulated<number>(await token.decimals(config.collateral));
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) {
      throw mismatch(config.collateral, decimals);
    }
    const symbol = simulated<string>(await token.symbol(config.collateral));
    if (!symbol.trim()) throw mismatch(config.collateral, decimals);
    return { contractId: config.collateral, decimals, symbol, source: "chain" };
  })();

  cache.set(cacheKey, loading);
  void loading.catch(() => {
    if (cache.get(cacheKey) === loading) cache.delete(cacheKey);
  });
  return loading;
}

export function clearCollateralUnitCache(): void {
  cache.clear();
}