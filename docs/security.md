# Frontend security headers and Content-Security-Policy

## Strategy: static headers, no dynamic rendering

Every route in this app prerenders as a static page (`docs/architecture.md`
"Rendering"). A nonce-based CSP requires a per-request nonce, which forces
dynamic rendering for all routes and raises TTFB. The chosen strategy is a
static policy emitted by `next.config.ts` `headers()`:

- `Content-Security-Policy-Report-Only` by default; set
  `NEXT_PUBLIC_CSP_ENFORCE=1` to send the enforcing header.
- `script-src` has no `'unsafe-inline'` and no `'unsafe-eval'` in production
  builds (`'unsafe-eval'` is added only in `next dev` for Turbopack HMR).
- `style-src` allows inline styles because React `style={{…}}` props and the
  wallet kit's runtime styles (twind) need them. This is limited to styles;
  `script-src` stays strict.
- `connect-src` is built by `lib/security/connect-origins.mjs` from the
  validated runtime configuration. Changing `.env.local` changes the policy.
- Before a mainnet build, add the issuer's home domain to
  `NEXT_PUBLIC_STELLAR_TOML_DOMAINS`. If the `stellar.toml` redirects to a
  different host, add that host too because CSP is checked on every redirect
  hop.
- Optional reporting: `NEXT_PUBLIC_CSP_REPORT_URL` adds `report-uri` and
  `report-to`.

| Variable | `connect-src` origins |
| --- | --- |
| `NEXT_PUBLIC_API_URL` | API origin and derived `ws:`/`wss:` socket origin |
| `NEXT_PUBLIC_STELLAR_RPC_URL`, `NEXT_PUBLIC_STELLAR_RPC_URLS` | Primary and failover RPC origins |
| `NEXT_PUBLIC_IPFS_GATEWAY_URL` | Every configured IPFS gateway origin |
| `NEXT_PUBLIC_IPFS_TRUSTLESS_GATEWAYS` | Every configured trustless gateway origin |
| `NEXT_PUBLIC_X402_URL` | x402 origin, when configured |
| `NEXT_PUBLIC_STELLAR_TOML_DOMAINS` | `https://` origin for each allowed issuer hostname |
| `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` | WalletConnect relay/verification origins, only when configured |
| Development mode | `ws://localhost:*` and `ws://127.0.0.1:*` |

Wallet popup origins for Albedo and Trezor are included independently of
WalletConnect configuration. The relay and popup lists are maintained in
`lib/security/connect-origins.mjs`. `lib/security/csp.ts` is pure and unit-tested; `next.config.ts` and
`scripts/check-headers.mjs` both use the same builder. Next 16 renamed
`middleware.ts` to `proxy.ts`; no proxy is used here, so the repositories'
`node_modules/next/dist/docs/01-app/03-api-reference/02-file-conventions/proxy.md`
and `content-security-policy` guide were consulted before choosing the static
approach.

To move to nonces later: add `proxy.ts` that generates a nonce, set
`x-nonce` on the request, read it in `app/layout.tsx` via `headers()`, and pass
it to `buildCsp`. Measure the TTFB and cache behaviour change first.

## Other headers

All paths get `X-Frame-Options: DENY`, `frame-ancestors 'none'`,
`Referrer-Policy: strict-origin-when-cross-origin`, a `Permissions-Policy`
that denies camera/microphone/geolocation/payment while allowing `usb`/`hid`
for hardware wallets, `X-Content-Type-Options: nosniff`, and HSTS in
production.

## Wallet kit origins

The kit's modal injects styles at runtime and some modules open popups or
iframes. `WALLET_CONNECT_ORIGINS` and `WALLET_POPUP_ORIGINS` in
`lib/security/connect-origins.mjs` list the relay, Albedo and Trezor endpoints.
WalletConnect relay origins are included only when a project id is configured.
When a new module is added, connect it under report-only first and record the
violations before adding an origin.

## Trusted Types and remaining work

Trusted Types (`require-trusted-types-for 'script'`) runs in report-only mode
alongside the CSP, under the `nextjs#bundler` policy name. It is not enforced:
the wallet kit and the Next.js bootstrap write script URLs and inline data, so
a narrowly scoped `default` policy must be registered and violations reviewed
before the directive moves into the enforcing header.

Rollout: ship report-only, collect reports for a release, fix violations, then
set `NEXT_PUBLIC_CSP_ENFORCE=1`. The header check (`npm run check:headers`)
asserts every header on `/`, `/markets`, `/markets/quick-view`,
`/reasoning/verify`, `/premium` and `/copy-trade`.

## Collateral asset issuer verification (SEP-1)

`lib/stellar/issuer-verification.ts` verifies the collateral asset's issuer
through SEP-1 (`home_domain` on the issuer account →
`https://<domain>/.well-known/stellar.toml` → matching `[[CURRENCIES]]` entry
with both `code` and `issuer`, plus `[DOCUMENTATION] ORG_NAME`).

- **Trust limit**: This proves only that the issuer account and the domain's
  `stellar.toml` agree; it does **not** prove the organization is trustworthy or
  that an asset is official Circle USDC. For mainnet, always pin the expected
  issuer in `NEXT_PUBLIC_USDC_ASSET` as the primary control, treating SEP-1
  verification as a second line of defense.
- **Browser CORS limitation**: SEP-1 requires `Access-Control-Allow-Origin: *`
  on `stellar.toml`. Many issuers do not configure CORS headers, causing browser
  fetches to fail. Network and CORS failures are reported as `"unverifiable"`
  (distinct from `"unverified"`), without any proxy or backend workaround.
- **Mainnet vs. testnet**: Mainnet fails closed (trustline creation and trading
  are blocked without an override when `status !== "verified"`). Testnet warns
  but allows, since the default test asset is self-issued and may lack a
  `home_domain`.
- **CSP allow-list**: Production issuer verification fetches only domains in
  `NEXT_PUBLIC_STELLAR_TOML_DOMAINS`; an unlisted home domain returns
  `"csp-blocked"` before making a request.

## Simulation effects guard

The wallet review validates the simulation from the transaction it will submit.
User writes require ledger state changes. The guard recognizes USDC trustlines
by their exact asset and restricts protocol bookkeeping to the invoked market
and configured collateral.

| Write | Source USDC | Market-core USDC | Position or market effect |
| --- | --- | --- | --- |
| Buy | −collateral in | +collateral in | One position on the selected market gains shares on the selected outcome |
| Sell | +collateral out | −collateral out | One position on the selected market loses shares on the selected outcome |
| Redeem | +settlement payout | −settlement payout | The selected position clears, including zero-payout redemptions |
| USDC transfer | −amount | Recipient delta if market-core is the recipient | The recipient gains the amount and positions stay unchanged |
| LP fees or pool remainder | +simulated payout | −simulated payout | Targeted fee bookkeeping or pool claim |
| LP transfer | 0 | 0 | The selected market's creator changes to the reviewed recipient |
| Expiry or fallback | 0 | 0 | The selected market and resolver state establish the outcome |

USDC deltas must match for every holder. Treasury USDC stays unchanged except
when treasury receives a reviewed USDC transfer.
