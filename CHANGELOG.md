# Changelog

All notable changes to PriceTruth are documented here.

## [0.1.1] - 2026-12-23

### Added
- Firefox for Android support: the Firefox manifest now declares
  `browser_specific_settings.gecko_android.strict_min_version: "142.0"` so AMO can offer the add-on on
  Firefox for Android. 142 is the first Android release with built-in data-collection consent
  (`data_collection_permissions`); Ed25519 Web Crypto needs only 129.
- Responsive popup for phone widths (360-430px) and the full-screen Android popup panel: fluid widths,
  wrapping button rows, touch targets of at least 44px and larger text on narrow screens or touch
  pointers. Desktop popup layout is unchanged.
- Export fallback for Firefox for Android (feature-detected): after an export, a "Saved file" panel
  offers *Open file* (new tab) and, for text exports, *Copy contents*, in case the blob download does
  not save. No new permissions, still fully local.
- Tests: Firefox Android manifest/version unit tests, save-capability unit tests, and a Playwright
  mobile-viewport popup E2E.
- README and landing page list "Firefox for Android: Coming soon".

### Changed
- Version bumped from 0.1.0 to 0.1.1 in `package.json`, `package-lock.json` and all manifests.
  Chrome and Edge packages are otherwise unchanged.

## [0.1.0]

- Initial release: local drip-fee ledger, UI-vs-payload subscription-trap auditor, fake urgency timer
  verifier, anonymized Share Drip-Fee Card, SHA-256 evidence bundle and offline Ed25519 Pro licensing.
  Live on Microsoft Edge Add-ons; Chrome Web Store and Firefox Add-ons (desktop) in review.
