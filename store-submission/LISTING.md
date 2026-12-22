# PriceTruth — Store Submission Listing Copy

Ready-to-paste copy for the Chrome Web Store, Microsoft Edge Add-ons and Firefox Add-ons (AMO).
Packages are produced by `npm run package:stores` into `store-packages/`.

- Source / homepage URL: https://github.com/zedjazz76/pricetruth
- Privacy policy URL: https://github.com/zedjazz76/pricetruth/blob/master/PRIVACY.md
- Pro checkout ("Get Lifetime Key"): https://zedjazz.gumroad.com/l/pricetruth-pro

| Store | Upload |
|---|---|
| Chrome Web Store | `store-packages/pricetruth-chrome-v0.1.0.zip` |
| Microsoft Edge Add-ons | `store-packages/pricetruth-edge-v0.1.0.zip` |
| Firefox AMO | `store-packages/pricetruth-firefox-v0.1.0.zip` + source: `store-packages/pricetruth-firefox-source-v0.1.0.zip` |

---

## Name
PriceTruth

## Short description (max 132 characters)
See hidden checkout fees, subscription traps and fake countdown timers. 100% local, zero data collection, no affiliate links.

## Category
- Chrome Web Store: Shopping
- Edge Add-ons: Shopping
- Firefox AMO: Shopping

## Full description

PriceTruth watches your checkout so you can see what you are really paying.

As you move from product page to cart, shipping and review, PriceTruth tracks the price and shows a live Drip-Fee Ratio: how much junk fees added on top of the advertised price. Legitimate sales tax, bottle deposits and shipping are separated out, so they are not counted as junk fees.

What PriceTruth detects:
• Drip fees added late in checkout (service fees, handling fees, convenience fees and similar)
• Pre-checked add-ons such as shipping protection or "donation" boxes
• Recurring subscription traps, where the page does not clearly say a charge repeats but the checkout data says it does
• Fake urgency countdown timers that reset when you reload the page

Free features (always available):
• Live Drip-Fee Ratio badge and full checkout fee breakdown
• Subscription-trap and fake-timer alerts
• Local Savings Ledger
• Share Drip-Fee Card (anonymized, with a subtle Free watermark)
• 1 free FTC / chargeback evidence bundle with SHA-256 integrity hash

PriceTruth Pro (optional, one-time $14.99 lifetime unlock):
• Unlimited SHA-256 evidence bundles for complaints or chargebacks
• Clean Share Drip-Fee Cards without the watermark
• Full Savings Ledger export (CSV / JSON)
Pro is unlocked by pasting a signed license key. The key is verified offline on your device. PriceTruth never contacts a license server.

Privacy by design:
• Zero network access: the extension's pages are locked down with connect-src 'none', so the browser blocks any outgoing request.
• No telemetry, analytics, ads or affiliate links.
• Payment card fields and payment-processor iframes are never read.
• Exports are scrubbed of personal information (emails, addresses, phone numbers, order IDs, card patterns, names).
• No coupon testing or coupon injection, and it never changes your cart or submits forms.

PriceTruth is a read-only auditor. It informs you; you decide what to do.

## Single purpose
PriceTruth has one purpose: to audit online checkout pages and inform the shopper about hidden fees, consent/subscription traps and fabricated urgency timers before they pay.

## Permission justifications

| Permission | Justification |
|---|---|
| `storage` | Stores checkout audit sessions, the local Savings Ledger, the locally verified Pro license key and the free evidence-export counter in the browser's local extension storage. Nothing is synced or transmitted. |
| `activeTab` | Lets the popup identify and display the audit results for the checkout tab the user is currently viewing when they open the popup. |
| Content scripts on `http://*/*`, `https://*/*` | Checkout pages can be on any merchant's site, so the read-only auditor must be able to observe prices and fee line items wherever the user shops. The scripts only read page content locally; payment-processor iframes are excluded by a denylist. No host permissions are requested beyond this. |
| Remote code | None. All JavaScript is packaged inside the extension. |

## Privacy disclosures

**This extension collects zero user data.**

- Chrome Web Store "Privacy practices": certify that the extension does not collect or use any of the listed data types (personally identifiable information, health, financial and payment information, authentication, personal communications, location, web history, user activity, website content). Tick all three Limited Use certifications. Privacy policy URL: https://github.com/zedjazz76/pricetruth/blob/master/PRIVACY.md
- Edge Add-ons: no data collection; privacy policy URL as above.
- Firefox AMO: manifest declares `browser_specific_settings.gecko.data_collection_permissions.required = ["none"]`.

## Data-use certification notes
PriceTruth reads checkout page content locally to perform its single purpose, but does not transmit it anywhere (enforced by `connect-src 'none'`). It does not collect financial or payment information; payment fields and payment iframes are excluded.

## Suggested screenshots (1280x800)
1. Popup showing Drip-Fee Ratio and fee breakdown on a checkout with junk fees.
2. Consent Traps & Timers panel with a "Verified Fake (Client-Reset)" verdict.
3. Share Drip-Fee Card preview.
4. Evidence bundle export with SHA-256 hash.
5. Pro panel showing offline activation and the "Pro" badge.
