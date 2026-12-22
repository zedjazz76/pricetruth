/**
 * Pro licensing E2E: offline activation in the popup, persistence across popup reopen, tampered-storage
 * fail-closed behavior, Free vs Pro gating, and 0 outbound network requests throughout.
 */
import { test, expect, type Page, type Request } from "playwright/test";
import { createPrivateKey, sign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { launchWithExtension, type Harness } from "./extension-harness.ts";

const PROD_PRIVATE = "/workspace/pricetruth-keys/ed25519_private.pem";

function b64url(b: Uint8Array): string {
  return Buffer.from(b).toString("base64url");
}
function makeKey(id: string): string {
  const seg = b64url(new TextEncoder().encode(JSON.stringify({ v: 1, tier: "pro", id })));
  const sig = sign(null, Buffer.from(seg, "ascii"), createPrivateKey(readFileSync(PROD_PRIVATE)));
  return "PTPRO-" + seg + "." + b64url(new Uint8Array(sig));
}

const LOCAL = ["chrome-extension:", "data:", "blob:", "about:", "chrome:", "devtools:"];
function isOutbound(u: string): boolean {
  try {
    const p = new URL(u);
    if (LOCAL.includes(p.protocol)) return false;
    return !(p.hostname === "127.0.0.1" || p.hostname === "localhost");
  } catch {
    return true;
  }
}

async function openPopup(h: Harness): Promise<Page> {
  const popup = await h.context.newPage();
  await popup.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "load" });
  await popup.waitForFunction(() => document.body.dataset["tier"] === "free" || document.body.dataset["tier"] === "pro");
  return popup;
}

test.describe("Pro licensing (offline)", () => {
  test.setTimeout(45000);
  test.skip(!existsSync(PROD_PRIVATE), "production signing key not present on this machine");
  let h: Harness;
  const outbound: string[] = [];
  const allRequests: string[] = [];

  test.beforeAll(async () => {
    h = await launchWithExtension();
    h.context.on("request", (req: Request) => {
      allRequests.push(req.url());
      if (isOutbound(req.url())) outbound.push(req.url());
    });
  });
  test.afterAll(async () => {
    await h?.close();
  });

  test("offline activation persists across popup reopen with 0 outbound requests", async () => {
    let popup = await openPopup(h);
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Free");
    await expect(popup.locator("#pt-pro-summary")).toContainText("Unlock Pro ($14.99 lifetime)");
    const buy = popup.locator("#pt-pro-buy");
    await expect(buy).toHaveAttribute("target", "_blank");
    await expect(buy).toHaveAttribute("rel", /noopener/);
    await expect(popup.locator("#pt-share-generate")).toBeEnabled();

    // Fresh profile: Share card works on Free and carries the watermark.
    // (No checkout in this tab, so generate a card from a stored session is not needed; check gating text instead.)
    await expect(popup.locator("#pt-evidence-quota")).toContainText("Free: 1 of 1");

    // Invalid key is rejected.
    await popup.locator("#pt-pro-details").evaluate((d) => { (d as HTMLDetailsElement).open = true; });
    await popup.fill("#pt-pro-key", "PTPRO-eyJ2IjoxLCJ0aWVyIjoicHJvIiwiaWQiOiJhYWFhYWFhYWFhYWEifQ." + "A".repeat(86));
    await popup.click("#pt-pro-activate");
    await expect(popup.locator("#pt-pro-status")).toContainText("not valid");
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Free");

    // Ledger export gated on Free.
    await popup.click("#pt-ledger-csv");
    await expect(popup.locator("#pt-ledger-status")).toContainText("Pro feature");

    // Valid key with messy whitespace/case activates offline.
    const key = makeKey("e2e0ff11ce01");
    const messy = "  ptpro-" + key.slice(6, 30) + "\n " + key.slice(30) + "  ";
    await popup.fill("#pt-pro-key", messy);
    await popup.click("#pt-pro-activate");
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Pro");
    await expect(popup.locator("#pt-pro-status")).toContainText("activated offline");
    await expect(popup.locator("#pt-pro-license-id")).toHaveText("e2e0ff11ce01");
    await popup.close();

    // Reopen: still Pro.
    popup = await openPopup(h);
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Pro");
    await expect(popup.locator("#pt-evidence-quota")).toContainText("Pro: unlimited");
    await popup.reload({ waitUntil: "load" });
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Pro");

    // Tamper with stored license in chrome.storage.local -> fails closed to Free.
    await popup.evaluate(async () => {
      const got = await chrome.storage.local.get("pt_pro_license");
      const rec = got["pt_pro_license"] as { key: string };
      const k = rec.key;
      rec.key = k.slice(0, -2) + (k.endsWith("A") ? "B" : "A") + k.slice(-1);
      await chrome.storage.local.set({ pt_pro_license: rec });
    });
    await popup.reload({ waitUntil: "load" });
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Free");

    // Re-activate, then deactivate.
    await popup.locator("#pt-pro-details").evaluate((d) => { (d as HTMLDetailsElement).open = true; });
    await popup.fill("#pt-pro-key", key);
    await popup.click("#pt-pro-activate");
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Pro");
    await popup.click("#pt-pro-deactivate");
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Free");

    // CSP still blocks fetch from the popup.
    const blocked = await popup.evaluate(async () => {
      try {
        await fetch("https://example.com/");
        return false;
      } catch {
        return true;
      }
    });
    expect(blocked).toBe(true);
    await popup.close();

    expect(outbound, "outbound requests: " + outbound.join(", ")).toEqual([]);
    const gumroad = allRequests.filter((u) => /gumroad/i.test(u));
    expect(gumroad).toEqual([]);
  });

  test("Free share card is watermarked; Pro share card is clean; free evidence bundle limit is 1", async () => {
    const page = await h.context.newPage();
    for (const stage of ["product", "cart", "shipping", "review"]) {
      await page.goto(h.baseUrl + "/fixtures/shopify-drip-48/" + stage, { waitUntil: "load" });
    }
    await page.waitForTimeout(800);
    await page.bringToFront();
    let popup = await h.context.newPage();
    await popup.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "load" });
    await page.bringToFront();
    await popup.reload({ waitUntil: "load" });
    await popup.waitForFunction(() => (document.getElementById("pt-ratio")?.textContent ?? "") !== "\u2013", undefined, { timeout: 15000 });
    await popup.click("#pt-share-generate");
    await expect(popup.locator("#pt-share-preview svg")).toHaveCount(1);
    expect(await popup.locator("#pt-share-preview").innerHTML()).toContain("pricetruth.org");

    const dl = async (sel: string) => {
      const [d] = await Promise.all([popup.waitForEvent("download", { timeout: 20000 }), popup.click(sel)]);
      return d;
    };
    await dl("#pt-evidence-json");
    await dl("#pt-evidence-html"); // same bundle: still allowed on Free
    await expect(popup.locator("#pt-evidence-quota")).toContainText("Free: 0 of 1");

    // Move to a different checkout -> different bundle -> gated on Free.
    for (const stage of ["product", "cart", "shipping", "review"]) {
      await page.goto(h.baseUrl + "/fixtures/woo-drip-15/" + stage, { waitUntil: "load" });
    }
    await page.waitForTimeout(800);
    await page.bringToFront();
    await popup.close();
    popup = await h.context.newPage();
    await popup.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "load" });
    await page.bringToFront();
    await popup.reload({ waitUntil: "load" });
    await popup.waitForFunction(() => (document.getElementById("pt-ratio")?.textContent ?? "") !== "\u2013", undefined, { timeout: 15000 });
    await popup.click("#pt-evidence-json");
    await expect(popup.locator("#pt-evidence-status")).toContainText("free evidence bundle has been used");

    // Activate Pro -> unlimited + clean card.
    await popup.locator("#pt-pro-details").evaluate((d) => { (d as HTMLDetailsElement).open = true; });
    await popup.fill("#pt-pro-key", makeKey("e2e0ff11ce02"));
    await popup.click("#pt-pro-activate");
    await expect(popup.locator("#pt-tier-badge")).toHaveText("Pro");
    await dl("#pt-evidence-json");
    await expect(popup.locator("#pt-evidence-status")).toContainText("exported locally");
    await popup.click("#pt-share-generate");
    await expect(popup.locator("#pt-share-preview svg")).toHaveCount(1);
    expect(await popup.locator("#pt-share-preview").innerHTML()).not.toContain("pricetruth.org");
    const [csv] = await Promise.all([popup.waitForEvent("download", { timeout: 20000 }), popup.click("#pt-ledger-csv")]);
    expect(csv.suggestedFilename()).toMatch(/savings-ledger.*\.csv$/);
    await popup.close();
    await page.close();
    expect(outbound, "outbound requests: " + outbound.join(", ")).toEqual([]);
  });
});
