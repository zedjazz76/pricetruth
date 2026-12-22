/**
 * Zero-egress acceptance test (M1).
 * Loads the unpacked MV3 extension, walks all 25 fixtures + payment boundary, opens the popup,
 * and asserts:
 *   - 0 requests to any non-loopback host from any context;
 *   - 0 network requests initiated by the extension (service worker, popup, extension pages);
 *   - 0 network requests initiated by content scripts (isolated world, attributed via CDP initiator stacks);
 *   - extension CSP is connect-src 'none' and a fetch from an extension page is blocked.
 */
import { test, expect, type Request } from "playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, DIST, type Harness } from "./extension-harness.ts";

interface Seen {
  url: string;
  method: string;
  resourceType: string;
  frameUrl: string | null;
  fromServiceWorker: boolean;
  initiatorType: string | null;
  initiatorUrls: string[];
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOCAL_SCHEMES = ["chrome-extension:", "moz-extension:", "data:", "blob:", "about:", "chrome:", "devtools:"];

function isNetworkUrl(u: string): boolean {
  try {
    const p = new URL(u);
    return !LOCAL_SCHEMES.includes(p.protocol);
  } catch {
    return true;
  }
}

function isLoopback(u: string): boolean {
  try {
    return LOOPBACK.has(new URL(u).hostname);
  } catch {
    return false;
  }
}

function collectInitiatorUrls(init: unknown, out: string[] = []): string[] {
  if (!init || typeof init !== "object") return out;
  const i = init as { url?: string; stack?: { callFrames?: { url?: string }[]; parent?: unknown } };
  if (i.url) out.push(i.url);
  for (const cf of i.stack?.callFrames ?? []) if (cf.url) out.push(cf.url);
  if (i.stack?.parent) collectInitiatorUrls({ stack: i.stack.parent }, out);
  return out;
}

test.describe("zero egress", () => {
  let h: Harness;
  test.beforeAll(async () => {
    h = await launchWithExtension();
  });
  test.afterAll(async () => {
    await h?.close();
  });

  test("manifest enforces connect-src 'none' and minimal permissions", async () => {
    const m = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8"));
    expect(m.manifest_version).toBe(3);
    expect(m.content_security_policy.extension_pages).toBe("script-src 'self'; object-src 'none'; connect-src 'none';");
    expect([...m.permissions].sort()).toEqual(["activeTab", "storage"]);
    expect(m.host_permissions).toEqual(["http://127.0.0.1/*", "http://localhost/*"]);
    expect(m.content_scripts[0].all_frames).toBe(true);
    const all = JSON.stringify(m);
    for (const bad of ["<all_urls>", "cookies", "history", "webRequest", "tabs"]) expect(all).not.toContain('"' + bad + '"');
  });

  test("0 external requests and 0 extension-initiated requests across all fixtures and popup", async () => {
    const seen: Seen[] = [];
    const cdpInitiators = new Map<string, { type: string | null; urls: string[] }[]>();

    const attachCdp = async (target: Parameters<typeof h.context.newCDPSession>[0]) => {
      const cdp = await h.context.newCDPSession(target);
      await cdp.send("Network.enable");
      cdp.on("Network.requestWillBeSent", (e) => {
        const list = cdpInitiators.get(e.request.url) ?? [];
        list.push({ type: e.initiator?.type ?? null, urls: collectInitiatorUrls(e.initiator) });
        cdpInitiators.set(e.request.url, list);
      });
    };

    h.context.on("request", (req: Request) => {
      let frameUrl: string | null = null;
      let fromSw = false;
      try {
        frameUrl = req.frame().url();
      } catch {
        frameUrl = null;
      }
      try {
        fromSw = req.serviceWorker() !== null;
      } catch {
        fromSw = false;
      }
      seen.push({ url: req.url(), method: req.method(), resourceType: req.resourceType(), frameUrl, fromServiceWorker: fromSw, initiatorType: null, initiatorUrls: [] });
    });

    const page = await h.context.newPage();
    await attachCdp(page);

    const manifest = (await (await fetch(h.baseUrl + "/fixtures.json")).json()) as { fixtures: { id: string; steps: { url: string }[] }[] };
    expect(manifest.fixtures).toHaveLength(25);
    let pagesVisited = 0;
    let activeMarkers = 0;
    for (const f of manifest.fixtures) {
      for (const s of f.steps) {
        const resp = await page.goto(s.url, { waitUntil: "load" });
        expect(resp?.status()).toBe(200);
        await expect(page.locator("html")).toHaveAttribute("data-pricetruth-active", "m1");
        activeMarkers++;
        pagesVisited++;
      }
    }
    await page.goto(h.baseUrl + "/payment-boundary", { waitUntil: "load" });
    await expect(page.locator("html")).toHaveAttribute("data-pricetruth-active", "m1");
    pagesVisited++;

    // Exercise recurring-trap checkout requests (page-initiated, loopback only).
    await page.goto(h.baseUrl + "/fixtures/trap-recurring-fetch-json/review");
    await page.click("#complete-purchase");
    await expect(page.locator("#checkout-result")).toContainText("ORD-992841");
    await page.goto(h.baseUrl + "/fixtures/trap-recurring-xhr-json/review");
    await page.click("#complete-purchase");
    await expect(page.locator("#checkout-result")).toContainText("ORD-992841");

    // Open the extension popup as an extension page.
    const popup = await h.context.newPage();
    await attachCdp(popup);
    await popup.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "load" });
    await expect(popup.locator("#pt-status")).toHaveText("Active (local only)");
    await expect(popup.locator("#pt-milestone")).toHaveText(/^M[1-4]$/);

    // CSP enforcement: any fetch from the extension popup must be rejected by connect-src 'none'.
    const blocked = await popup.evaluate(async (base) => {
      const results: Record<string, string> = {};
      for (const target of ["https://example.com/", base + "/healthz"]) {
        try {
          await fetch(target);
          results[target] = "ALLOWED";
        } catch (e) {
          results[target] = "BLOCKED: " + String(e);
        }
      }
      return results;
    }, h.baseUrl);
    for (const v of Object.values(blocked)) expect(v).toMatch(/^BLOCKED/);

    // Give late requests a chance to surface.
    await page.waitForTimeout(1000);

    // Attribute CDP initiators.
    for (const s of seen) {
      const cdp = cdpInitiators.get(s.url);
      if (cdp && cdp.length) {
        s.initiatorType = cdp[0]!.type;
        s.initiatorUrls = cdp.flatMap((c) => c.urls);
      }
    }

    const network = seen.filter((s) => isNetworkUrl(s.url));
    const external = network.filter((s) => !isLoopback(s.url));
    const isPageBridgePassThrough = (urls: string[]): boolean => {
      if (!urls.length) return false;
      const extUrls = urls.filter((u) => u.startsWith("chrome-extension://"));
      const pageUrls = urls.filter((u) => !u.startsWith("chrome-extension://"));
      // Only a read-only pass-through when every extension frame is content/page_bridge.js AND a page script originated the call.
      return extUrls.length > 0 && pageUrls.length > 0 && extUrls.every((u) => u.endsWith("/content/page_bridge.js"));
    };
    const extensionInitiated = network.filter(
      (s) =>
        s.fromServiceWorker ||
        (s.frameUrl ?? "").startsWith("chrome-extension://") ||
        (s.initiatorUrls.some((u) => u.startsWith("chrome-extension://")) && !isPageBridgePassThrough(s.initiatorUrls)),
    );
    const extensionResourceLoads = seen.filter((s) => s.url.startsWith("chrome-extension://"));

    console.log("[zero_egress] pages visited: " + pagesVisited + ", content-script active markers: " + activeMarkers);
    console.log("[zero_egress] total requests observed: " + seen.length + " (network: " + network.length + ", chrome-extension:// internal loads: " + extensionResourceLoads.length + ")");
    console.log("[zero_egress] external (non-loopback) network requests: " + external.length);
    console.log("[zero_egress] extension-initiated network requests: " + extensionInitiated.length);
    console.log("[zero_egress] popup fetch attempts: " + JSON.stringify(blocked));
    const hosts = [...new Set(network.map((s) => new URL(s.url).host))];
    console.log("[zero_egress] network hosts contacted: " + JSON.stringify(hosts));

    expect(pagesVisited).toBe(101);
    expect(external, JSON.stringify(external)).toHaveLength(0);
    expect(extensionInitiated, JSON.stringify(extensionInitiated)).toHaveLength(0);
    for (const hst of hosts) expect(["127.0.0.1:8787"].includes(hst) || hst.startsWith("127.0.0.1:")).toBe(true);
    // Positive control: the page itself did make loopback requests (so monitoring is working).
    expect(network.length).toBeGreaterThan(100);
  });
});
