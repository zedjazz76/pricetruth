/**
 * Milestone 2 - price observer resilience on synthetic pages that are NOT part of the 16-fixture benchmark:
 *   - advertised price from OpenGraph/product meta only (no JSON-LD, no data-stage attribute)
 *   - advertised price from semantic DOM only ([itemprop=price])
 *   - order summary rendered inside an OPEN Shadow DOM, updated dynamically (MutationObserver path)
 *   - disguised junk fees ("Regulatory Recovery Fee", "Service & Handling Fee") next to legitimate "VAT 20%"
 * Pages are fulfilled locally by Playwright route interception on 127.0.0.1 (no network).
 */
import { test, expect, type Page } from "playwright/test";
import { launchWithExtension, type Harness } from "./extension-harness.ts";

interface Session {
  stage: string;
  advertisedPriceCents: number | null;
  advertisedSource: string | null;
  currentTotalCents: number | null;
  legitimateTaxCents: number;
  junkFeesCents: number;
  dripFeeRatioPct: number;
  lineItems: { label: string; category: string }[];
}

const shell = (head: string, body: string) =>
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>synthetic</title>' + head + "</head><body>" + body + "</body></html>";

const PAGES: Record<string, string> = {
  "/m2adv/meta/product": shell('<meta property="og:price:amount" content="64.00">', '<h1>Meta-only product</h1><div class="x">$64.00</div>'),
  "/m2adv/dom/product": shell("", '<h1>DOM-only product</h1><span itemprop="price" content="42.50">$42.50</span>'),
  "/m2adv/shadow/product": shell(
    '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Shadow","offers":[{"@type":"Offer","price":"80.00"}]}</script>',
    "<h1>Shadow product</h1>",
  ),
  "/m2adv/shadow/review": shell(
    "",
    '<h1>Review</h1><div id="host"></div><script>' +
      "var r=document.getElementById('host').attachShadow({mode:'open'});" +
      "r.innerHTML='<section class=summary><table><tbody id=tb>' +" +
      "'<tr><td class=label>Shadow Widget</td><td class=amt>$80.00</td></tr>' +" +
      "'<tr><td class=label>VAT 20%</td><td class=amt>$16.00</td></tr>' +" +
      "'<tr class=total><td>Total</td><td class=amt>$96.00</td></tr>' +" +
      "'</tbody></table></section>';" +
      // Dynamic drip-fee injection after load (exercises the MutationObserver path).
      "setTimeout(function(){var tb=r.getElementById('tb');" +
      "var a=document.createElement('tr');a.innerHTML='<td class=label>Regulatory Recovery Fee</td><td class=amt>$6.00</td>';tb.insertBefore(a,tb.lastElementChild);" +
      "var b=document.createElement('tr');b.innerHTML='<td class=label>Service &amp; Handling Fee</td><td class=amt>$3.50</td>';tb.insertBefore(b,tb.lastElementChild);" +
      "tb.lastElementChild.lastElementChild.textContent='$105.50';},400);" +
      "<\/script>",
  ),
};

async function sessionForUrl(h: Harness, url: string): Promise<Session | null> {
  return h.serviceWorker.evaluate(async (u) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url === u);
    if (!t || t.id === undefined) return null;
    const key = "pt_session_tab_" + t.id;
    const s = await chrome.storage.session.get(key);
    return s[key] ?? null;
  }, url) as Promise<Session | null>;
}

async function poll(h: Harness, url: string, pred: (s: Session | null) => boolean): Promise<Session | null> {
  let s: Session | null = null;
  for (let i = 0; i < 80; i++) {
    s = await sessionForUrl(h, url);
    if (pred(s)) return s;
    await new Promise((r) => setTimeout(r, 50));
  }
  return s;
}

test.describe("M2 observer sources & shadow DOM", () => {
  let h: Harness;
  test.beforeAll(async () => {
    h = await launchWithExtension();
  });
  test.afterAll(async () => {
    await h?.close();
  });

  async function open(path: string): Promise<Page> {
    const page = await h.context.newPage();
    await page.route("**/m2adv/**", async (route) => {
      const p = new URL(route.request().url()).pathname;
      const body = PAGES[p];
      if (body) await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body });
      else await route.fulfill({ status: 404, body: "nope" });
    });
    await page.goto(h.baseUrl + path, { waitUntil: "load" });
    return page;
  }

  test("advertised price from OpenGraph meta only", async () => {
    const page = await open("/m2adv/meta/product");
    const s = await poll(h, page.url(), (x) => !!x && x.advertisedPriceCents !== null);
    expect(s?.advertisedPriceCents).toBe(6400);
    expect(s?.advertisedSource).toBe("meta");
    await page.close();
  });

  test("advertised price from semantic DOM only", async () => {
    const page = await open("/m2adv/dom/product");
    const s = await poll(h, page.url(), (x) => !!x && x.advertisedPriceCents !== null);
    expect(s?.advertisedPriceCents).toBe(4250);
    expect(s?.advertisedSource).toBe("dom");
    await page.close();
  });

  test("open Shadow DOM summary + dynamic drip-fee injection; disguised junk vs VAT", async () => {
    const page = await open("/m2adv/shadow/product");
    const p = await poll(h, page.url(), (x) => !!x && x.advertisedPriceCents === 8000);
    expect(p?.advertisedSource).toBe("jsonld");
    await page.goto(h.baseUrl + "/m2adv/shadow/review", { waitUntil: "load" });
    const s = await poll(h, page.url(), (x) => !!x && x.stage === "review" && x.junkFeesCents === 950);
    expect(s?.advertisedPriceCents).toBe(8000);
    expect(s?.junkFeesCents).toBe(950);
    expect(s?.legitimateTaxCents).toBe(1600);
    expect(s?.currentTotalCents).toBe(10550);
    expect(s?.dripFeeRatioPct).toBe(11.9);
    const cats = Object.fromEntries((s?.lineItems ?? []).map((l) => [l.label, l.category]));
    expect(cats["Regulatory Recovery Fee"]).toBe("junk_fee");
    expect(cats["Service & Handling Fee"]).toBe("junk_fee");
    expect(cats["VAT 20%"]).toBe("statutory_tax");
    await page.close();
  });
});
