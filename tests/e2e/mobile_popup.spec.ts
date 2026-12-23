/**
 * Firefox for Android readiness: the popup rendered at phone viewports (360x740, 390x844, 430x932),
 * as Firefox for Android shows extension popups as a full-screen panel.
 * Asserts: no horizontal overflow (also with a real checkout session: line items + traps), key controls
 * visible, touch targets >= 44px, readable fonts, and the Android export fallback (open/copy).
 */
import { test, expect, type Page } from "playwright/test";
import { launchWithExtension, type Harness } from "./extension-harness.ts";

const FF_ANDROID_UA = "Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0";
const PHONES = [
  { width: 360, height: 740 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
];

let h: Harness;
let checkout: Page;
test.beforeAll(async () => {
  h = await launchWithExtension();
  checkout = await h.context.newPage();
  for (const stage of ["product", "cart", "shipping", "review"]) {
    await checkout.goto(h.baseUrl + "/fixtures/shopify-drip-48/" + stage, { waitUntil: "load" });
  }
  await checkout.waitForTimeout(1500);
});
test.afterAll(async () => {
  await h?.close();
});

async function openPopup(
  viewport: { width: number; height: number },
  opts: { userAgent?: string; withSession?: boolean } = {},
): Promise<Page> {
  await checkout.bringToFront();
  const page = await h.context.newPage();
  if (opts.userAgent) {
    await page.addInitScript((ua: string) => {
      Object.defineProperty(Navigator.prototype, "userAgent", { get: () => ua, configurable: true });
    }, opts.userAgent);
  }
  await page.setViewportSize(viewport);
  await checkout.bringToFront();
  await page.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "load" });
  await page.waitForFunction(() => document.body.dataset["tier"] === "free" || document.body.dataset["tier"] === "pro");
  if (opts.withSession) {
    await checkout.bringToFront();
    await page.reload({ waitUntil: "load" });
    await expect(page.locator("#pt-ratio")).toHaveText("+48%");
  }
  await page.locator("#pt-pro-details").evaluate((d) => ((d as HTMLDetailsElement).open = true));
  return page;
}

async function overflowReport(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const wide: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("body *"))) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > vw + 0.5 || r.left < -0.5)) wide.push(el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + " right=" + r.right.toFixed(1));
    }
    return { vw, docScroll: document.documentElement.scrollWidth, bodyScroll: document.body.scrollWidth, wide };
  });
}

async function smallTargets(page: Page) {
  return page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>("button, input, summary, a[href], select, textarea"))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.height < 44 || r.width < 44) out.push((el.id || el.tagName) + " " + r.width.toFixed(1) + "x" + r.height.toFixed(1));
    }
    return out;
  });
}

test.describe("popup on phone viewports (Firefox for Android)", () => {
  for (const vp of PHONES) {
    for (const withSession of [false, true]) {
      test(
        "no horizontal overflow and key controls visible at " + vp.width + "x" + vp.height + (withSession ? " (with checkout session)" : ""),
        async () => {
          const page = await openPopup(vp, { withSession });
          if (withSession) {
            await page.locator("#pt-share-generate").click();
            await expect(page.locator("#pt-share-preview")).toBeVisible();
          }
          const o = await overflowReport(page);
          expect(o.docScroll, "document scrollWidth").toBeLessThanOrEqual(o.vw);
          expect(o.bodyScroll, "body scrollWidth").toBeLessThanOrEqual(o.vw);
          expect(o.wide, "elements wider than viewport").toEqual([]);
          for (const id of ["#pt-ratio", "#pt-share-generate", "#pt-ledger-abandoned", "#pt-evidence-html", "#pt-evidence-json", "#pt-pro-key", "#pt-pro-activate"]) {
            await expect(page.locator(id), id).toBeVisible();
            const box = await page.locator(id).boundingBox();
            expect(box!.x).toBeGreaterThanOrEqual(0);
            expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 0.5);
          }
          await page.close();
        },
      );
    }

    test("touch targets >= 44px and readable fonts at " + vp.width + "x" + vp.height, async () => {
      const page = await openPopup(vp, { withSession: true });
      expect(await smallTargets(page)).toEqual([]);
      const fonts = await page.evaluate(() => {
        const px = (sel: string) => parseFloat(getComputedStyle(document.querySelector(sel)!).fontSize);
        return { body: px("body"), button: px("#pt-share-generate"), note: px(".note"), input: px("#pt-pro-key") };
      });
      expect(fonts.body).toBeGreaterThanOrEqual(14);
      expect(fonts.button).toBeGreaterThanOrEqual(14);
      expect(fonts.note).toBeGreaterThanOrEqual(13);
      expect(fonts.input).toBeGreaterThanOrEqual(16); // avoids Android focus auto-zoom
      await page.close();
    });
  }

  test("desktop popup keeps compact layout (no mobile enlargement at 800px wide)", async () => {
    const page = await openPopup({ width: 800, height: 600 });
    const o = await overflowReport(page);
    expect(o.docScroll).toBeLessThanOrEqual(o.vw);
    const hgt = await page.locator("#pt-share-generate").evaluate((b) => b.getBoundingClientRect().height);
    expect(hgt).toBeLessThan(44);
    await page.close();
  });
});

test.describe("export fallback on Firefox for Android", () => {
  test("Firefox Android UA: Share card + evidence export offer Open / Copy fallbacks", async () => {
    const page = await openPopup({ width: 390, height: 844 }, { userAgent: FF_ANDROID_UA, withSession: true });
    expect(await page.evaluate(() => document.body.dataset["platform"])).toBe("firefox-android");
    await expect(page.locator("#pt-save-fallback")).toBeHidden();

    await page.locator("#pt-share-generate").click();
    await page.locator("#pt-share-png").click();
    const fb = page.locator("#pt-save-fallback");
    await expect(fb).toBeVisible();
    const open = page.locator("#pt-save-open");
    await expect(open).toBeVisible();
    expect(await open.getAttribute("href")).toMatch(/^blob:/);
    await expect(page.locator("#pt-save-copy")).toBeHidden(); // PNG is binary: open only

    await page.locator("#pt-evidence-json").click();
    await expect(fb).toBeVisible();
    await expect(page.locator("#pt-save-copy")).toBeVisible();
    await page.locator("#pt-save-copy").click();
    await expect(page.locator("#pt-save-status")).toContainText(/copied|select/i);

    const o = await overflowReport(page);
    expect(o.docScroll).toBeLessThanOrEqual(o.vw);
    expect(o.wide).toEqual([]);
    expect(await smallTargets(page)).toEqual([]);
    await page.close();
  });

  test("desktop UA: exports do not show the fallback panel", async () => {
    const page = await openPopup({ width: 800, height: 600 }, { withSession: true });
    expect(await page.evaluate(() => document.body.dataset["platform"] ?? "desktop")).toBe("desktop");
    await page.locator("#pt-share-generate").click();
    const dl = page.waitForEvent("download");
    await page.locator("#pt-share-svg").click();
    expect((await dl).suggestedFilename()).toMatch(/\.svg$/);
    await expect(page.locator("#pt-save-fallback")).toBeHidden();
    await page.close();
  });
});
