export const notFound = () => new AppError(404, 'MARKET_NOT_FOUND', 'x');
export class CopyTradePendingError extends AppError {
  constructor() {
    super(202, 'COPY_TRADE_PENDING', 'x');
  }
}
export const mismatch = (res) => sendError(res, 422, 'IDEMPOTENCY_KEY_MISMATCH', 'x');
export const stale = () => new ExitError('EXIT_STALE_QUOTE', 'x');
export const early = () => new AppError(400, 'MARKET_NOT_ON_CHAIN', 'x');
export const late = () => new AppError(
  409,
  'MARKET_NOT_ON_CHAIN',
  'x',
);
export const built = (code) => new AppError(402, code, 'x');
