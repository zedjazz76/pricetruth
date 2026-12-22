# PriceTruth (INV-024) — Milestone 1 PoC

100% local, zero-affiliate, zero-telemetry Manifest V3 extension (TypeScript) that audits checkout
drip fees, UI-vs-payload recurring subscription traps, and fabricated urgency countdown timers.

Milestone 1 delivers: MV3 scaffold with zero-egress CSP, payment-field / payment-iframe guardrails,
and a local 25-fixture checkout harness with ground-truth labels.

## Requirements

- Node.js >= 22 (developed on Node 24)
- Chromium / Chrome for Testing that supports `--load-extension` (Playwright's bundled Chromium).
  Branded Google Chrome >= 137 ignores `--load-extension`.

## Install

```bash
npm ci            # or: npm install
npx playwright install chromium   # only if Playwright's Chromium is not already present
npm run licenses  # dependency license audit (fails on anything outside MIT/Apache-2.0/ISC/BSD)
```

If Playwright's Chromium is missing but a Chrome for Testing binary exists elsewhere, point the E2E
harness at it with `PRICETRUTH_CHROMIUM=/path/to/chrome`.

## Build

```bash
npm run build     # esbuild -> unpacked extension in dist/
npm run typecheck # strict TypeScript (tsc --noEmit)
```

`dist/` contains `manifest.json`, `background/service_worker.js`, `content/index.js`,
`popup/popup.{html,css,js}` and `rules/*.json`. No sourcemaps, no dev server, no external URLs.

## Test

```bash
npm test          # vitest unit tests (payment denylist matching, fixture manifest integrity)
npm run test:e2e  # builds, then runs Playwright: zero_egress.spec.ts + payment_boundary.spec.ts
npm run test:all  # build + typecheck + vitest + Playwright
```

E2E tests launch a headed Chromium (extensions need a display; use `xvfb-run -a npm run test:e2e`
on headless machines).

## Fixtures

```bash
npm run fixtures               # serves http://127.0.0.1:8787 (PORT env to change)
node fixtures/server.ts --write-static   # refresh static snapshots in fixtures/sites/
```

- `/` fixture index, `/fixtures.json` manifest of all 25 fixtures with ground-truth labels
- `/fixtures/<id>/{product|cart|shipping|review}` the 25 multi-step checkouts
- `/payment-boundary` instrumented payment-boundary page
- `/payment-iframe/stripe`, `/payment-iframe/paypal` simulated payment-processor iframes
- `POST /api/checkout` local echo endpoint used by the recurring-payload trap fixtures

All buyer data is synthetic: Alex Tester, alex.tester@example.invalid, 742 Evergreen Way,
ORD-992841, 4111-xxxx-xxxx-1111.

| # | Category | Count |
|---|---|---|
| 1 | Shopify / WooCommerce / Stripe-style drip fees (+8% .. +48%) | 7 |
| 2 | Ticketing & food-delivery drip pricing | 4 |
| 3 | Legitimate sales tax / bottle deposit / shipping negative controls | 5 |
| 4 | Pre-checked add-on (2) & UI-vs-payload recurring (3) traps | 5 |
| 5 | Fabricated client timers (2) & server-backed deadlines (2) | 4 |

## Load unpacked

1. `npm run build`
2. Chrome/Edge: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, select `dist/`.
3. `npm run fixtures`, open `http://127.0.0.1:8787/`, walk a checkout, click the PriceTruth toolbar icon.

## Verify zero egress in DevTools

1. On `chrome://extensions`, click **service worker** under PriceTruth to open its DevTools.
2. Open the **Network** tab, enable **Preserve log**, and load `http://127.0.0.1:8787/payment-boundary`
   and several fixture checkouts. The service worker Network log stays empty.
3. Right-click the PriceTruth popup -> **Inspect**, open **Network**, reload the popup: only local
   `chrome-extension://` resources load; nothing goes to any host.
4. In the page DevTools console run `fetch('https://example.com')` from the popup's DevTools context:
   it fails with `TypeError: Failed to fetch` because `connect-src 'none'` is enforced.
5. On a checkout page, inspect a simulated Stripe iframe (`/payment-iframe/stripe`): the frame's
   `<html>` element has **no** `data-pricetruth-active` attribute, while the top checkout page has
   `data-pricetruth-active="m1"`.

## Security boundaries

- `content_security_policy.extension_pages = "script-src 'self'; object-src 'none'; connect-src 'none';"`
- Permissions: `storage`, `activeTab`; host permissions only `http://127.0.0.1/*`, `http://localhost/*`.
- Content script (`all_frames: true`) exits immediately (`return;`) inside payment-processor frames
  and simulated payment iframes listed in `rules/payment_denylist.json`.
- `isSensitivePaymentElement()` / `isPaymentFrame()` guard every future DOM/payload inspector.
- Read-only auditor: no coupon testing, no cart/price injection, no form submission.

## License

MIT. All dependencies are MIT / Apache-2.0 / ISC / BSD (see `npm run licenses`).
