/**
 * PriceTruth export saving with capability detection (Firefox for Android support).
 *
 * Desktop browsers save exports through a blob: URL + <a download>. Firefox for Android does not ship the
 * downloads API, and blob downloads there have been unreliable across releases, so on Android (or whenever
 * the download attribute is unsupported) the popup also offers an in-popup fallback: "Open file" (opens the
 * blob in a new tab so it can be saved/shared from the browser) and, for text exports, "Copy contents".
 * Everything stays local: blob: URLs only, no network, no new permissions.
 */

export interface SaveEnv {
  userAgent?: string;
  anchorDownloadSupported?: boolean;
  downloadsApiAvailable?: boolean;
}

export interface SaveCapabilities {
  android: boolean;
  strategy: "anchor-download" | "open-in-tab";
  /** Show the in-popup Open/Copy fallback after each export. */
  offerFallback: boolean;
}

export function isFirefoxAndroid(ua: string | undefined | null): boolean {
  if (!ua) return false;
  return /Android/i.test(ua) && /Firefox\//i.test(ua);
}

export function detectSaveCapabilities(env: SaveEnv): SaveCapabilities {
  const android = isFirefoxAndroid(env.userAgent);
  const anchorOk = env.anchorDownloadSupported !== false;
  return {
    android,
    strategy: anchorOk ? "anchor-download" : "open-in-tab",
    offerFallback: android || !anchorOk,
  };
}

/** Reads capabilities from the live browser without throwing when APIs are missing. */
export function detectBrowserSaveCapabilities(): SaveCapabilities {
  let userAgent = "";
  let anchorDownloadSupported = true;
  let downloadsApiAvailable = false;
  try {
    userAgent = typeof navigator !== "undefined" ? String(navigator.userAgent ?? "") : "";
  } catch {
    /* ignore */
  }
  try {
    anchorDownloadSupported = typeof HTMLAnchorElement !== "undefined" && "download" in HTMLAnchorElement.prototype;
  } catch {
    /* ignore */
  }
  try {
    const g = globalThis as unknown as { browser?: { downloads?: unknown }; chrome?: { downloads?: unknown } };
    downloadsApiAvailable = Boolean(g.browser?.downloads ?? g.chrome?.downloads);
  } catch {
    /* ignore */
  }
  return detectSaveCapabilities({ userAgent, anchorDownloadSupported, downloadsApiAvailable });
}

export function isTextExport(blob: Blob): boolean {
  return /^(text\/|application\/(json|xml|svg))/i.test(blob.type) || /svg|json|csv|html/.test(blob.type);
}
