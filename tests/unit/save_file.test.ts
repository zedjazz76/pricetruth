/**
 * Save/download capability detection for Firefox for Android.
 * The downloads API does not exist on Firefox for Android, and blob: downloads there have historically
 * been unreliable, so exports must offer an in-popup fallback (open / copy) on Android.
 */
import { describe, it, expect } from "vitest";
import { detectSaveCapabilities, isFirefoxAndroid } from "../../src/popup/save_file.ts";

const UA = {
  ffAndroid: "Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0",
  ffDesktop: "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
  chrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  edge: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
};

describe("isFirefoxAndroid", () => {
  it("detects Firefox for Android only", () => {
    expect(isFirefoxAndroid(UA.ffAndroid)).toBe(true);
    expect(isFirefoxAndroid(UA.ffDesktop)).toBe(false);
    expect(isFirefoxAndroid(UA.chrome)).toBe(false);
    expect(isFirefoxAndroid("")).toBe(false);
  });
});

describe("detectSaveCapabilities", () => {
  const anchorOk = { anchorDownloadSupported: true };

  it("desktop Chrome/Edge/Firefox: anchor download, no fallback panel", () => {
    for (const ua of [UA.chrome, UA.edge, UA.ffDesktop]) {
      const c = detectSaveCapabilities({ userAgent: ua, ...anchorOk, downloadsApiAvailable: false });
      expect(c.strategy).toBe("anchor-download");
      expect(c.offerFallback).toBe(false);
    }
  });

  it("Firefox for Android: still attempts the anchor download but always offers the fallback", () => {
    const c = detectSaveCapabilities({ userAgent: UA.ffAndroid, ...anchorOk, downloadsApiAvailable: false });
    expect(c.android).toBe(true);
    expect(c.strategy).toBe("anchor-download");
    expect(c.offerFallback).toBe(true);
  });

  it("no anchor download support: falls back to opening the blob in a tab", () => {
    const c = detectSaveCapabilities({ userAgent: UA.chrome, anchorDownloadSupported: false, downloadsApiAvailable: false });
    expect(c.strategy).toBe("open-in-tab");
    expect(c.offerFallback).toBe(true);
  });

  it("tolerates a missing navigator / anchor (feature detection never throws)", () => {
    const c = detectSaveCapabilities({});
    expect(["anchor-download", "open-in-tab"]).toContain(c.strategy);
  });
});
