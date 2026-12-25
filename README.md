# PriceTruth (INV-024)

100% local, zero-affiliate, zero-telemetry Manifest V3 extension (TypeScript) that audits checkout
drip fees, UI-vs-payload recurring subscription traps, and fabricated urgency countdown timers.

Milestone 1 delivers: MV3 scaffold with zero-egress CSP, payment-field / payment-iframe guardrails,
and a local 25-fixture checkout harness with ground-truth labels.

- **Website:** https://zedjazz76.github.io/pricetruth/
- **Source repository:** https://github.com/zedjazz76/pricetruth
- **Privacy policy:** https://github.com/zedjazz76/pricetruth/blob/master/PRIVACY.md
- **PriceTruth Pro (optional lifetime license):** https://zedjazz.gumroad.com/l/pricetruth-pro
- **Microsoft Edge Add-ons (Live):** https://microsoftedge.microsoft.com/addons/detail/gckoobjhkbccfcpjdpnpdlhocanokgnk
- **Chrome Web Store:** Coming soon (in review)
- **Firefox Add-ons (Live):** https://addons.mozilla.org/en-US/firefox/addon/pricetruth/
- **Firefox for Android (Live):** https://addons.mozilla.org/en-US/firefox/addon/pricetruth/

## Milestones

| Milestone | Delivered |
|---|---|
| M1 | MV3 TypeScript scaffold, `connect-src 'none'` CSP, payment-field/iframe guardrails, 25 local fixtures, zero-egress + payment-boundary E2E |
| M2 | Multi-step funnel state machine, tax vs. shipping vs. junk-fee classifier, live Drip-Fee Ratio badge, 16-fixture precision/recall/latency benchmark |
| M3 | Pre-checked add-on detector, read-only MAIN-world `fetch`/XHR/form payload bridge, UI-vs-payload recurring-consent auditor, deterministic urgency-timer verifier |
| M4 | Deterministic PII scrubber, anonymized Share Drip-Fee Card (SVG + PNG), IndexedDB savings ledger + session persistence, FTC / State AG / chargeback evidence bundle (HTML + JSON, SHA-256), full 25-fixture benchmark |

### Milestone 4 features (popup)

- **Share Drip-Fee Card** — *Generate card* renders an inline SVG preview; *Download SVG* / *Download PNG*
  save the card locally. The card shows the merchant domain only, advertised vs. checkout price, legit tax,
  shipping, itemized junk fees, detected trap badges (pre-checked add-ons, recurring-consent mismatches,
  verified-fake timers) and the footer "Verified 100% local · Zero telemetry · PriceTruth". System font
  stacks only; no external fonts, images or URLs. PNG is rasterized with native `OffscreenCanvas`/Canvas 2D.
  Every text input passes through `src/shared/pii_scrubber.ts` before SVG serialization.
- **Savings Ledger** — *Abandoned*, *Unchecked Trap*, *Proceeded Informed* log the action for the current
  checkout into IndexedDB (`pricetruth_local_db` → `savings_ledger`). The popup shows cumulative avoided
  junk fees, avoided recurring charges and the five most recent entries. The service worker mirrors every
  checkout session into `checkout_sessions`.
- **Export Evidence Bundle** — *Download HTML Report* / *Download JSON Bundle* produce a timestamped,
  self-contained bundle: audit metadata (UTC + local time, merchant domain, version, zero-egress
  attestation), product → cart → shipping → review price progression, fee classification with Drip-Fee
  Ratio, all trap findings, and a sanitized DOM snapshot (scripts, iframes, form fields and payment inputs
  removed; buyer PII scrubbed). A SHA-256 hash over canonical JSON (recursively key-sorted, compact,
  UTF-8) is computed with Web Crypto and embedded in both files. To verify, remove the `integrity`
  object from the JSON, canonicalize, and compare SHA-256.
- **PII scrubber** (`scrubPiiText`, `scrubPiiObject`) redacts emails, street addresses / PO boxes /
  city-state-ZIP, phone numbers, order/confirmation/invoice/tracking IDs, JWTs, UUIDs, hex and query-param
  tokens, card numbers and masked/last-4 patterns, and buyer names (explicit list, structural labels such as
  "Bill to:", "Ship to:", "Customer:", "Hello,", "Signed in as", and names discovered from buyer blocks).
  Output is XML/HTML-escaped.

## Free vs. Pro (offline Ed25519 licensing)

| | Free | Pro ($14.99 one-time, lifetime) |
|---|---|---|
| Live Drip-Fee Ratio badge, fee breakdown | yes | yes |
| Subscription-trap and fake-timer alerts | yes | yes |
| Local Savings Ledger view | yes | yes |
| Share Drip-Fee Card | yes (subtle `pricetruth.org · Free` watermark) | yes (clean, no watermark) |
| FTC / chargeback SHA-256 evidence bundle | 1 free bundle | unlimited |
| Savings Ledger CSV/JSON export | – | yes |

Pro license keys have the form `PTPRO-<base64url payload>.<base64url Ed25519 signature>`, where the
payload is `{"v":1,"tier":"pro","id":"<12 hex>"}` (no personal data, so keys can be pre-generated in bulk
for a storefront such as Gumroad). `src/shared/license.ts` verifies the signature with the browser's
native Web Crypto Ed25519 implementation against the public key embedded in
`src/shared/license_public_key.ts`. Verification is 100% offline: no activation server and no license
pings, so `connect-src 'none'` stays intact. The stored key (`chrome.storage.local` → `pt_pro_license`)
is re-verified every time the popup loads, so tampered storage falls back to Free. The
"Get Lifetime Key" link is an ordinary `<a target="_blank">` that opens the checkout page in a new tab.

The Ed25519 **private** signing key and generated key batches live outside the repository
(default `/workspace/pricetruth-keys/`) and must never be committed.

```bash
node scripts/generate_license_key.mjs --count 500 --out /workspace/pricetruth-keys/gumroad_keys_batch1.txt
node scripts/generate_license_key.mjs --verify /workspace/pricetruth-keys/gumroad_keys_batch1.txt
```

## Browsers and store packages

Offline Ed25519 verification needs native Web Crypto Ed25519: Chrome/Edge >= 137 and Firefox >= 129
(`minimum_chrome_version: 137`, Firefox `strict_min_version: 129.0`).

### Firefox for Android

The Firefox package (`manifest.firefox.json`) declares
`browser_specific_settings.gecko_android.strict_min_version: "142.0"`, which makes AMO offer the same
add-on on Firefox for Android (without `gecko_android`, AMO lists an add-on for desktop only).

- **Why 142.0:** Firefox's built-in data-collection consent (`gecko.data_collection_permissions`,
  which PriceTruth sets to `required: ["none"]`) is supported on Firefox for Android 142 and later
  (desktop 140+): <https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/>.
  Every other API PriceTruth uses has a lower Android floor: Web Crypto Ed25519 import/verify
  (Firefox 129), `content_scripts[].world: "MAIN"` (128), `storage.session` (115), `action` (109),
  OffscreenCanvas (105), IndexedDB, and `<a download>`.
- **Background:** Android has no MV3 service workers, so the Firefox manifest uses an event page
  (`background.scripts`), which Android supports.
- **Popup:** responsive layout for phone widths (360-430px) and the full-screen Android popup panel:
  fluid widths, wrapping button rows, >= 44px touch targets and >= 14px text on narrow screens or
  touch pointers. Desktop popups keep the compact layout.
- **Exports:** the `downloads` API does not exist on Firefox for Android, so exports use blob: URLs
  with `<a download>`. On Firefox for Android (feature-detected from the user agent), or if the
  download attribute is unsupported, each export also shows a **Saved file** panel with *Open file*
  (opens the blob in a new tab to save or share) and, for text exports, *Copy contents*.
- **Not yet tested on a real Android device.** Before submitting, run
  `npx web-ext lint --source-dir <unzipped firefox package>` and, if possible,
  `web-ext run -t firefox-android` on a device or emulator.

```bash
npm run build:prod       # production build -> dist-prod/ (content scripts on https://*/* + http://*/*)
npm run package:dogfood  # unpacked dogfood zip with a single top-level folder
npm run package:stores   # store-packages/: chrome, edge, firefox zips (flat root) + firefox source zip for AMO
```

See `store-submission/LISTING.md` for store listing copy and permission justifications, `PRIVACY.md`
for the privacy policy and `LICENSE` for the MIT license.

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
npm test          # vitest unit tests (classifier, funnel, consent auditor, timers, PII scrubber, share card, evidence export)
npm run test:e2e  # builds, then runs all Playwright specs (zero egress, payment boundary, M2 funnel,
                  # observer sources, M3 traps & timers, M4 full 25-fixture benchmark)
npm run test:all  # build + typecheck + vitest + Playwright
```

E2E tests launch a headed Chromium (extensions need a display; use `xvfb-run -a npm run test:e2e`
on headless machines).

## Benchmarks

| Report | Suite |
|---|---|
| `test-results/m2_funnel_benchmark.json` | 16 price/tax/drip fixtures: precision, recall, tax-vs-junk misclassification, p95 overhead |
| `test-results/m3_traps_and_timers.json` | 5 consent traps + 4 urgency timers |
| `test-results/m4_full_benchmark.json` | All 25 fixtures + Share Card PII redaction, IndexedDB persistence, evidence SHA-256, every §7 GO threshold |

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

MIT (see `LICENSE`, Copyright 2026 Robert Dunn). All dependencies are MIT / Apache-2.0 / ISC / BSD (see `npm run licenses`).
