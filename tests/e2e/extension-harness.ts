/** Shared Playwright harness: launches Chromium with the unpacked MV3 extension from dist/. */
import { chromium, type BrowserContext, type Worker } from "playwright";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startFixtureServer } from "../../fixtures/server.ts";

export const DIST = resolve(process.cwd(), "dist");

/** Prefer Playwright's own Chromium; fall back to a preinstalled Chrome for Testing on this box. */
export function resolveChromium(): string | undefined {
  if (process.env.PRICETRUTH_CHROMIUM) return process.env.PRICETRUTH_CHROMIUM;
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return undefined; // Playwright default
  } catch {
    /* ignore */
  }
  const fallback = "/workspace/moc-hospital-patient-jacket/pw-browsers/chromium-1259/chrome-linux64/chrome";
  return existsSync(fallback) ? fallback : undefined;
}

export interface Harness {
  context: BrowserContext;
  extensionId: string;
  serviceWorker: Worker;
  baseUrl: string;
  close: () => Promise<void>;
}

export async function launchWithExtension(): Promise<Harness> {
  if (!existsSync(join(DIST, "manifest.json"))) throw new Error("dist/manifest.json missing - run npm run build first");
  const fixtures = await startFixtureServer(0);
  const userDataDir = mkdtempSync(join(tmpdir(), "pricetruth-e2e-"));
  const executablePath = resolveChromium();
  const context = await chromium.launchPersistentContext(userDataDir, {
    ...(executablePath ? { executablePath } : {}),
    headless: false,
    args: [
      "--disable-extensions-except=" + DIST,
      "--load-extension=" + DIST,
      "--no-first-run",
      "--no-default-browser-check",
      // Test-isolation only: make sure the browser itself never talks to the network.
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost",
    ],
  });
  let sw = context.serviceWorkers().find((w) => w.url().startsWith("chrome-extension://"));
  if (!sw) {
    sw = await context.waitForEvent("serviceworker", { predicate: (w) => w.url().startsWith("chrome-extension://"), timeout: 15000 });
  }
  const extensionId = new URL(sw.url()).host;
  return {
    context,
    extensionId,
    serviceWorker: sw,
    baseUrl: fixtures.baseUrl,
    close: async () => {
      await context.close().catch(() => undefined);
      await new Promise<void>((r) => fixtures.server.close(() => r()));
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}
