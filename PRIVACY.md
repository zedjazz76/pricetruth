# PriceTruth Privacy Policy

_Last updated: December 22, 2026_

Canonical URL of this policy: https://github.com/zedjazz76/pricetruth/blob/master/PRIVACY.md

**Short version: PriceTruth collects no user data, sends nothing anywhere, and has no telemetry, analytics, ads or affiliate links.**

## What PriceTruth does

PriceTruth is a browser extension that reads checkout pages you visit to point out hidden "drip" fees, pre-checked add-ons, recurring-subscription traps and fake countdown timers. All of this analysis happens inside your own browser.

## No data collection, no network access

- The extension's pages run under the Content Security Policy `script-src 'self'; object-src 'none'; connect-src 'none';`. The `connect-src 'none'` rule means the browser itself blocks the extension from making any network request (fetch, XMLHttpRequest, WebSocket, sendBeacon, etc.).
- PriceTruth has no server. It does not upload, sell, share or sync anything.
- There are no analytics, crash reporters, tracking pixels, remote configuration or advertising SDKs.
- There are no affiliate links, and PriceTruth never applies, tests or injects coupon codes.

## What is stored, and where

Everything PriceTruth stores stays on your device, in the extension's own local storage:

- Checkout audit sessions and your Savings Ledger entries (IndexedDB `pricetruth_local_db`). Stored page addresses are reduced to the site's origin, and query strings are removed.
- Your Pro license key, if you activate one (`chrome.storage.local` key `pt_pro_license`), and a local counter of free evidence-bundle exports (`pt_free_exports_used`).

You can remove this data by clearing the extension's data or uninstalling PriceTruth.

## Payment information is never read

PriceTruth deliberately excludes payment fields and payment-processor frames. Content scripts stop immediately inside payment-processor iframes (for example card-entry frames from payment providers), and card number, CVV and similar payment inputs are never read. Evidence bundles and Share Drip-Fee Cards pass through a deterministic PII scrubber that redacts emails, addresses, phone numbers, order IDs, tokens, card-number patterns and buyer names before anything is saved or exported.

## Pro license keys are verified offline

If you buy PriceTruth Pro, you receive a signed license key (`PTPRO-...`). PriceTruth checks the key's Ed25519 signature entirely on your device using a built-in public key. It never contacts a license server, so activating Pro does not change the zero-network guarantee. The "Get Lifetime Key" link simply opens the seller's checkout page in a new browser tab, like any normal link.

## Files you export

Share Drip-Fee Cards (SVG/PNG), evidence bundles (HTML/JSON) and ledger exports (CSV/JSON) are saved to your computer through the browser's normal download mechanism. Nothing is uploaded. You decide whether and where to share them.

## Permissions

- `storage`: keeps audit sessions, the savings ledger, the local Pro license and the free-export counter on your device.
- `activeTab`: lets the popup show the audit for the checkout tab you are viewing.
- Content scripts on `http://*/*` and `https://*/*`: read checkout page content locally to detect fees and traps.

## Changes

If this policy ever changes, the updated version will be published with the extension and in the source repository.

## Contact

Questions can be raised through the support contact on the extension's store listing.
