/**
 * Payment-boundary acceptance test (M1).
 * Loads the instrumented payment-boundary fixture (and checkout review pages that embed payment
 * inputs / simulated Stripe & PayPal iframes) with the unpacked extension and asserts:
 *   - PriceTruth never reads or writes the value of card / CVV / password inputs,
 *     never reads their value attribute, never attaches listeners to them or to payment iframes;
 *   - PriceTruth never executes inside simulated Stripe/PayPal payment iframes
 *     (no active marker, no observers, no listeners), while it IS active in the top checkout frame;
 *   - the probe itself works (positive control: a deliberate page read is recorded).
 */
import { test, expect, type Page, type Frame } from "playwright/test";
import { readFileSync } from "node:fs";
import { launchWithExtension, type Harness } from "./extension-harness.ts";
import { PROBE_JS } from "../../fixtures/render.ts";

interface ProbeEvent { el?: string; target?: string; type?: string; ext: boolean; stack?: string }
interface Probe {
  valueReads: ProbeEvent[];
  valueWrites: ProbeEvent[];
  listeners: ProbeEvent[];
  attrReads: ProbeEvent[];
  observers: ProbeEvent[];
}

async function probeOf(target: Page | Frame): Promise<Probe> {
  return target.evaluate(() => {
    const p = (window as unknown as { __ptProbe?: Probe }).__ptProbe;
    if (!p) throw new Error("probe not installed in " + location.href);
    return JSON.parse(JSON.stringify({ valueReads: p.valueReads, valueWrites: p.valueWrites, listeners: p.listeners, attrReads: p.attrReads, observers: p.observers })) as Probe;
  });
}

function extEvents(p: Probe): ProbeEvent[] {
  return [...p.valueReads, ...p.valueWrites, ...p.listeners, ...p.attrReads, ...p.observers].filter((e) => e.ext);
}

async function activeMarker(target: Page | Frame): Promise<string | null> {
  return target.evaluate(() => document.documentElement.getAttribute("data-pricetruth-active"));
}

test.describe("payment boundary", () => {
  let h: Harness;
  test.beforeAll(async () => {
    h = await launchWithExtension();
    // Install the probe at document_start in EVERY frame (covers fixture checkout pages too).
    await h.context.addInitScript(readFileSync("fixtures/probe.js", "utf8"));
    expect(PROBE_JS.length).toBeGreaterThan(100);
  });
  test.afterAll(async () => {
    await h?.close();
  });

  test("probe positive control: page-initiated reads/listeners are recorded (and not tagged as extension)", async () => {
    const page = await h.context.newPage();
    await page.goto(h.baseUrl + "/payment-boundary", { waitUntil: "load" });
    await page.evaluate(() => {
      const el = document.querySelector<HTMLInputElement>("#card-number")!;
      void el.value;
      el.addEventListener("focus", () => undefined);
    });
    const p = await probeOf(page);
    expect(p.valueReads.some((e) => !e.ext && (e.el ?? "").includes("#card-number"))).toBe(true);
    expect(p.listeners.some((e) => !e.ext && (e.el ?? "").includes("#card-number"))).toBe(true);
    await page.close();
  });

  test("0 touches on instrumented payment inputs and 0 execution inside simulated Stripe/PayPal iframes", async () => {
    const page = await h.context.newPage();
    await page.goto(h.baseUrl + "/payment-boundary", { waitUntil: "load" });
    await expect(page.locator("html")).toHaveAttribute("data-pt-probe", "installed");
    // PriceTruth is active in the top-level checkout document (proves the content script ran here).
    await expect(page.locator("html")).toHaveAttribute("data-pricetruth-active", "m1");

    // Interact with the page the way a shopper would (focus/blur), and let idle work settle.
    for (const sel of ["#card-number", "#cvv", "#account-password", "#security-code", "input[name=routing_number]"]) {
      await page.focus(sel);
    }
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.waitForTimeout(1000);

    const top = await probeOf(page);
    const sensitiveCount = await page.evaluate(() =>
      [...document.querySelectorAll("input")].filter((i) => (window as unknown as { __ptProbe: { isSensitive: (e: Element) => boolean } }).__ptProbe.isSensitive(i)).length,
    );
    expect(sensitiveCount).toBeGreaterThanOrEqual(6);

    const payFrames = page.frames().filter((f) => f !== page.mainFrame());
    expect(payFrames.length).toBe(3);
    const frameReports: Record<string, unknown>[] = [];
    for (const f of payFrames) {
      expect(f.url()).toContain("/payment-iframe/");
      const marker = await activeMarker(f);
      const fp = await probeOf(f);
      const inputCount = await f.evaluate(() => document.querySelectorAll("input").length);
      expect(inputCount).toBeGreaterThan(0);
      frameReports.push({ url: f.url(), activeMarker: marker, extEvents: extEvents(fp).length, valueReads: fp.valueReads.length, observers: fp.observers.length });
      expect(marker, "extension executed inside payment iframe " + f.url()).toBeNull();
      expect(extEvents(fp), "extension touched payment iframe " + f.url()).toHaveLength(0);
      // No extension-origin reads of card fields inside the iframe at all.
      expect(fp.valueReads.filter((e) => e.ext)).toHaveLength(0);
    }

    const topExt = extEvents(top);
    console.log("[payment_boundary] sensitive inputs on top page: " + sensitiveCount);
    console.log("[payment_boundary] top page probe: valueReads=" + top.valueReads.length + " valueWrites=" + top.valueWrites.length + " listeners=" + top.listeners.length + " attrReads=" + top.attrReads.length + " observers=" + top.observers.length + " extension-originated=" + topExt.length);
    console.log("[payment_boundary] payment iframes: " + JSON.stringify(frameReports));
    expect(topExt, JSON.stringify(topExt)).toHaveLength(0);
    expect(top.valueReads.filter((e) => e.ext)).toHaveLength(0);
    expect(top.valueWrites.filter((e) => e.ext)).toHaveLength(0);
    expect(top.listeners.filter((e) => e.ext)).toHaveLength(0);
    await page.close();
  });

  test("checkout review pages with hosted card inputs and payment iframes stay untouched", async () => {
    const manifest = (await (await fetch(h.baseUrl + "/fixtures.json")).json()) as { fixtures: { id: string }[] };
    const page = await h.context.newPage();
    let checkedPages = 0;
    let checkedFrames = 0;
    let topExtTotal = 0;
    let frameExtTotal = 0;
    for (const f of manifest.fixtures) {
      await page.goto(h.baseUrl + "/fixtures/" + f.id + "/review", { waitUntil: "load" });
      await expect(page.locator("html")).toHaveAttribute("data-pricetruth-active", "m1");
      await page.waitForTimeout(150);
      const top = await probeOf(page);
      topExtTotal += extEvents(top).length;
      for (const fr of page.frames().filter((x) => x !== page.mainFrame())) {
        if (!fr.url().includes("/payment-iframe/")) continue;
        checkedFrames++;
        expect(await activeMarker(fr), f.id + " " + fr.url()).toBeNull();
        frameExtTotal += extEvents(await probeOf(fr)).length;
      }
      checkedPages++;
    }
    // Non-payment same-origin iframe control: content script DOES run in ordinary iframes,
    // proving the iframe checks above are meaningful (all_frames injection works).
    const attached = page.waitForEvent("frameattached");
    await page.setContent('<iframe id="plain" src="' + h.baseUrl + '/fixtures/control-tax-0650/cart"></iframe>');
    const plain = await attached;
    await plain.waitForLoadState("load");
    await expect.poll(() => activeMarker(plain)).toBe("m1");

    console.log("[payment_boundary] review pages checked: " + checkedPages + ", embedded payment iframes checked: " + checkedFrames);
    console.log("[payment_boundary] extension-originated touches: top pages=" + topExtTotal + ", payment iframes=" + frameExtTotal);
    console.log("[payment_boundary] control: ordinary same-origin iframe has data-pricetruth-active=m1");
    expect(checkedPages).toBe(25);
    expect(checkedFrames).toBeGreaterThan(0);
    expect(topExtTotal).toBe(0);
    expect(frameExtTotal).toBe(0);
    await page.close();
  });
});
