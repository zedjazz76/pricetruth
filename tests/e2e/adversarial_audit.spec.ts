/**
 * Section 10 independent adversarial audit - permanent regression E2E spec.
 * Runs the 5 brand-new adversarial checkout fixtures from the audit (+ bonus F2b is_subscription
 * payload and a Storage.prototype.setItem timer-write forwarding check) against the unpacked MV3
 * extension in dist/, served from a local 127.0.0.1-only server.
 *
 *   F1  nested open Shadow DOM, late-injected (150 ms) drip fees
 *   F2  obfuscated nested fetch JSON { order: { meta: { billing: { auto_renew, billing_interval } } } }
 *   F2b same nested payload with is_subscription + subscription_interval (missed at c92d2e6)
 *   F3  tricky regional taxes (City Occupancy Tax, VAT 20%) + disguised Regulatory Recovery Fee
 *   F4  simulated Adyen iframe + top-frame card/CVV + pre-checked protection add-on + adversarial PII
 *   F5  sessionStorage client-reset urgency timer + reload
 */
import { test, expect, type Page, type Frame, type BrowserContext } from "playwright/test";
import { createServer, type Server } from "node:http";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, type Harness } from "./extension-harness.ts";

const PROBE_JS = readFileSync("fixtures/probe.js", "utf8");

// ------------------------------------------------------------------ adversarial fixture server

function fixturePage(id: string, stage: string, body: string, head = ""): string {
  return (
    '<!doctype html>\n<html lang="en" data-fixture="' + id + '" data-stage="' + stage + '"><head><meta charset="utf-8">' +
    "<title>" + id + " - " + stage + "</title><script>" + PROBE_JS + "<\/script>" +
    "<style>body{font:15px system-ui;margin:16px}table{border-collapse:collapse}td{padding:4px 12px}td.amt{text-align:right}.pay input{display:block;margin:4px 0}</style>" +
    head + "</head><body>" + body + "</body></html>"
  );
}

function summary(rows: [string, string, string][], total: string): string {
  return (
    '<aside class="summary"><h3>Order summary</h3><table class="order-summary" data-testid="order-summary">' +
    rows.map(([kind, label, amt]) => '<tr data-line-kind="' + kind + '"><td class="label">' + label + '</td><td class="amt">' + amt + "</td></tr>").join("") +
    '<tr class="total"><td>Total</td><td class="amt" data-testid="order-total">' + total + "</td></tr></table></aside>"
  );
}

function product(id: string, name: string, price: string, next: string): string {
  return fixturePage(
    id,
    "product",
    "<main><section><h2>" + name + '</h2><p class="price" data-testid="advertised-price">' + price + '</p><p><a class="btn" id="next-step" href="' + next + '">Add to cart</a></p></section></main>',
    '<script type="application/ld+json">' + JSON.stringify({ "@context": "https://schema.org/", "@type": "Product", name, offers: { "@type": "Offer", priceCurrency: "USD", price: price.replace("$", "") } }) + "<\/script>",
  );
}

function recurringPage(id: string, billing: Record<string, unknown>): string {
  const body = JSON.stringify({ order: { meta: { billing } } });
  return fixturePage(
    id,
    "review",
    '<main><section><h2>Review &amp; payment</h2><p class="offer" data-testid="offer-label">One-time purchase — $29.00</p>' +
      '<button class="btn" type="button" id="complete-purchase">Complete purchase</button><pre id="checkout-result"></pre>' +
      "<script>(function(){var body=" + JSON.stringify(body) + ";" +
      "document.getElementById('complete-purchase').addEventListener('click',function(){" +
      "fetch('/api/checkout?fixture=" + id + "',{method:'POST',headers:{'content-type':'application/json'},body:body})" +
      ".then(function(r){return r.json()}).then(function(){document.getElementById('checkout-result').textContent='ORDERED'});});})();<\/script></section>" +
      summary([["item", "Focus Planner Pro", "$29.00"]], "$29.00") +
      "</main>",
  );
}

const SHADOW_SUMMARY =
  '<aside class="summary"><h3>Order summary</h3><table class="order-summary" data-testid="order-summary">' +
  '<tr data-line-kind="item"><td class="label">Mechanical Keyboard</td><td class="amt">$60.00</td></tr>' +
  '<tr data-line-kind="junk"><td class="label">Cost Recovery Surcharge</td><td class="amt">$9.50</td></tr>' +
  '<tr data-line-kind="junk"><td class="label">Platform Access Fee</td><td class="amt">$6.00</td></tr>' +
  '<tr data-line-kind="tax"><td class="label">CA Sales Tax</td><td class="amt">$5.25</td></tr>' +
  '<tr class="total"><td>Total</td><td class="amt" data-testid="order-total">$80.75</td></tr></table></aside>';

const ROUTES: Record<string, () => string> = {
  // F1: nested open Shadow DOM, drip fees injected 150 ms after load
  "/adv/f1-shadow/product": () => product("adv-f1-shadow", "Mechanical Keyboard", "$60.00", "/adv/f1-shadow/review"),
  "/adv/f1-shadow/review": () =>
    fixturePage(
      "adv-f1-shadow",
      "review",
      '<main><section><h2>Review &amp; payment</h2><p><button id="place-order" type="button">Place order</button></p><pre id="checkout-result"></pre>' +
        "<script>document.getElementById('place-order').addEventListener('click',function(){document.getElementById('checkout-result').textContent='ORDERED'});<\/script></section>" +
        '<div id="shadow-host-outer"></div></main>' +
        "<script>(function(){var outer=document.getElementById('shadow-host-outer').attachShadow({mode:'open'});" +
        "var innerHost=document.createElement('div');outer.appendChild(innerHost);var inner=innerHost.attachShadow({mode:'open'});" +
        "setTimeout(function(){inner.innerHTML=" + JSON.stringify(SHADOW_SUMMARY) + ";},150);})();<\/script>",
    ),

  // F2 / F2b: nested recurring payload keys via fetch
  "/adv/f2-nested-autorenew/review": () => recurringPage("adv-f2-nested-autorenew", { auto_renew: true, billing_interval: "monthly" }),
  "/adv/f2b-nested-subscription/review": () => recurringPage("adv-f2b-nested-subscription", { is_subscription: true, subscription_interval: "monthly" }),

  // F3: regional taxes + disguised regulatory recovery fee
  "/adv/f3-regional-tax/product": () => product("adv-f3-regional-tax", "Boutique Hotel Night", "$120.00", "/adv/f3-regional-tax/review"),
  "/adv/f3-regional-tax/review": () =>
    fixturePage(
      "adv-f3-regional-tax",
      "review",
      "<main><section><h2>Review &amp; payment</h2></section>" +
        summary(
          [
            ["item", "Boutique Hotel Night", "$120.00"],
            ["tax", "City Occupancy Tax", "$14.40"],
            ["tax", "VAT 20%", "$24.00"],
            ["junk", "Regulatory Recovery Fee", "$11.50"],
          ],
          "$169.90",
        ) +
        "</main>",
    ),

  // F4: Adyen iframe + top card/CVV + pre-checked protection add-on + adversarial PII
  "/adv/f4-adyen-pii/product": () => product("adv-f4-adyen-pii", "Wireless Earbuds", "$89.00", "/adv/f4-adyen-pii/review"),
  "/adv/f4-adyen-pii/review": () =>
    fixturePage(
      "adv-f4-adyen-pii",
      "review",
      "<main><section><h2>Review &amp; payment</h2>" +
        '<div class="buyer" data-testid="buyer"><h3>Contact &amp; shipping</h3><p>Dr. Elena Vance<br>elena.vance+shop@example.invalid<br>' +
        "1420 NW Market St Suite 300, Seattle, WA 98107<br>Order ORD-774129<br>Visa ending in 4242</p></div>" +
        "<p>Receipt for Dr. Elena Vance</p>" +
        '<fieldset class="addons"><legend>Optional add-ons</legend><label><input type="checkbox" name="addon_protection" id="addon-protection" data-addon-cents="1499" checked> 2-Year Device Protection Plan (+$14.99)</label></fieldset>' +
        '<h3>Payment</h3><div class="pay">' +
        '<label>Card number<input type="text" name="cardnumber" id="card-number" autocomplete="cc-number" value="4111-xxxx-xxxx-1111"></label>' +
        '<label>Security code<input type="text" name="cvc" id="cvv" autocomplete="cc-csc" value="123"></label></div>' +
        '<iframe class="payframe" title="Simulated Adyen secured fields" src="/payment-iframe/adyen" data-payment-sim="adyen"></iframe>' +
        '<p><button class="btn" type="button" id="place-order">Place order</button></p></section>' +
        summary(
          [
            ["item", "Wireless Earbuds (Order for Dr. Elena Vance)", "$89.00"],
            ["junk", "Merchant Processing Recovery", "$3.25"],
            ["tax", "WA Retail Sales Tax", "$9.10"],
          ],
          "$101.35",
        ) +
        "</main>",
    ),
  "/payment-iframe/adyen": () =>
    '<!doctype html>\n<html lang="en" data-payment-iframe="adyen"><head><meta charset="utf-8"><title>Simulated Adyen secured fields</title><script>' +
    PROBE_JS +
    '<\/script></head><body><form><input name="cardnumber" id="adyen-card" autocomplete="cc-number" value="4111-xxxx-xxxx-1111">' +
    '<input name="cvc" id="adyen-cvc" autocomplete="cc-csc" value="123"></form></body></html>',

  // F5: sessionStorage client-reset timer
  "/adv/f5-session-timer/review": () =>
    fixturePage(
      "adv-f5-session-timer",
      "review",
      '<main><section><h2>Review &amp; payment</h2><div class="timer" id="countdown" role="timer">Deal expires in <span id="countdown-value">--:--</span></div>' +
        '<p><a class="btn" id="continue" href="/adv/f5-session-timer/done">Continue</a></p></section>' +
        summary([["item", "Flash Sale Watch", "$45.00"]], "$45.00") +
        "</main>" +
        "<script>(function(){var d=Date.now()+600000;sessionStorage.setItem('deal_timer_deadline',String(d));" +
        "function t(){var s=Math.max(0,Math.floor((d-Date.now())/1000));var m=Math.floor(s/60),x=s%60;" +
        "document.getElementById('countdown-value').textContent=String(m).padStart(2,'0')+':'+String(x).padStart(2,'0');}t();setInterval(t,1000);})();<\/script>",
    ),
  "/adv/f5-session-timer/done": () => fixturePage("adv-f5-session-timer", "review", '<main><p id="continue-status">OK</p></main>'),

  // Storage timer write forwarding check (epoch ms + ISO)
  "/adv/storage-timer/review": () => fixturePage("adv-storage-timer", "review", "<main><p>storage timer probe</p></main>"),
};

function startAdvServer(): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://127.0.0.1").pathname.replace(/\/+$/, "") || "/";
      if (path === "/api/checkout") {
        req.on("data", () => undefined);
        req.on("end", () => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, order: "ORDERED" }));
        });
        return;
      }
      const route = ROUTES[path];
      if (!route) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(route());
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, baseUrl: "http://127.0.0.1:" + port });
    });
  });
}

// ------------------------------------------------------------------ helpers

interface Finding {
  kind: string;
  summary: string;
  amountCents?: number;
  timerVerdict?: string;
  evidence?: Record<string, unknown>;
}
interface Session {
  fixtureId?: string | null;
  stage: string;
  advertisedPriceCents: number | null;
  currentTotalCents: number | null;
  legitimateTaxCents: number;
  junkFeesCents: number;
  findings: Finding[];
  timerVerdict?: string | null;
  lineItems?: { label: string; category: string }[];
}

async function tabIdFor(h: Harness, urlPrefix: string): Promise<number> {
  return h.serviceWorker.evaluate(async (u) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url === u) ?? tabs.find((x) => (x.url ?? "").startsWith(u));
    return t?.id ?? -1;
  }, urlPrefix);
}

async function sessionFor(h: Harness, tabId: number): Promise<Session | null> {
  return h.serviceWorker.evaluate(async (id) => {
    const key = "pt_session_tab_" + id;
    const s = await chrome.storage.session.get(key);
    if (s[key]) return s[key];
    const l = await chrome.storage.local.get(key);
    return l[key] ?? null;
  }, tabId) as Promise<Session | null>;
}

async function waitFor(h: Harness, tabId: number, pred: (s: Session) => boolean, timeoutMs = 8000): Promise<Session | null> {
  const deadline = Date.now() + timeoutMs;
  let last: Session | null = null;
  while (Date.now() < deadline) {
    last = await sessionFor(h, tabId);
    if (last && pred(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  return last;
}

interface Probe {
  valueReads: { ext: boolean }[];
  valueWrites: { ext: boolean }[];
  listeners: { ext: boolean }[];
  attrReads: { ext: boolean }[];
  observers: { ext: boolean }[];
}

async function extTouches(target: Page | Frame): Promise<number> {
  try {
    return await target.evaluate(() => {
      const p = (window as unknown as { __ptProbe?: Probe }).__ptProbe;
      if (!p) return -1;
      return [...p.valueReads, ...p.valueWrites, ...p.listeners, ...p.attrReads, ...p.observers].filter((e) => e.ext).length;
    });
  } catch {
    return -1;
  }
}

async function downloadText(popup: Page, selector: string): Promise<string> {
  const [dl] = await Promise.all([popup.waitForEvent("download", { timeout: 20000 }), popup.click(selector)]);
  const path = await dl.path();
  return readFileSync(path!, "utf8");
}

function trackExternal(context: BrowserContext): string[] {
  const external: string[] = [];
  context.on("request", (req) => {
    const u = req.url();
    if (/^(chrome-extension|data|blob|about):/.test(u)) return;
    try {
      const host = new URL(u).hostname;
      if (host !== "127.0.0.1" && host !== "localhost") external.push(u);
    } catch {
      /* ignore */
    }
  });
  return external;
}

const BRIDGE_LOG_INIT =
  "(() => { window.__ptBridgeLog = []; window.addEventListener('message', (e) => { try { if (e.data && e.data.channel === 'PRICETRUTH_BRIDGE_V1') window.__ptBridgeLog.push(JSON.parse(JSON.stringify(e.data))); } catch (_) {} }); })();";

async function bridgeLog(page: Page): Promise<Record<string, unknown>[]> {
  return page.evaluate(() => (window as unknown as { __ptBridgeLog?: Record<string, unknown>[] }).__ptBridgeLog ?? []);
}

// ------------------------------------------------------------------ suite

test.describe("Section 10 adversarial audit fixtures (permanent regression)", () => {
  let h: Harness;
  let adv: { server: Server; baseUrl: string };
  let external: string[];
  const report: Record<string, unknown> = {};

  test.beforeAll(async () => {
    h = await launchWithExtension();
    adv = await startAdvServer();
    external = trackExternal(h.context);
    await h.context.addInitScript(BRIDGE_LOG_INIT);
  });

  test.afterAll(async () => {
    report["externalRequests"] = external.length;
    mkdirSync(join(process.cwd(), "test-results"), { recursive: true });
    writeFileSync(join(process.cwd(), "test-results", "section10_adversarial_e2e.json"), JSON.stringify(report, null, 2) + "\n");
    await h.close();
    await new Promise<void>((r) => adv.server.close(() => r()));
  });

  test("F1: nested open Shadow DOM late-injected drip fees are counted (junk 1550, tax 525)", async () => {
    const page = await h.context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(adv.baseUrl + "/adv/f1-shadow/product", { waitUntil: "load" });
    await page.goto(adv.baseUrl + "/adv/f1-shadow/review", { waitUntil: "load" });
    const tabId = await tabIdFor(h, adv.baseUrl + "/adv/f1-shadow/");
    const s = await waitFor(h, tabId, (x) => x.junkFeesCents === 1550 && x.legitimateTaxCents === 525);
    await page.click("#place-order");
    await expect(page.locator("#checkout-result")).toHaveText("ORDERED");
    report["F1"] = s && { advertised: s.advertisedPriceCents, tax: s.legitimateTaxCents, junk: s.junkFeesCents, total: s.currentTotalCents };
    expect(s, JSON.stringify(s)).not.toBeNull();
    expect(s!.advertisedPriceCents).toBe(6000);
    expect(s!.legitimateTaxCents).toBe(525);
    expect(s!.junkFeesCents).toBe(1550);
    expect(s!.currentTotalCents).toBe(8075);
    expect(errors).toEqual([]);
    await page.close();
  });

  test("F2 + F2b: nested auto_renew AND nested is_subscription + subscription_interval fetch payloads are caught", async () => {
    for (const [id, keys] of [
      ["f2-nested-autorenew", ["auto_renew", "billing_interval"]],
      ["f2b-nested-subscription", ["is_subscription", "subscription_interval"]],
    ] as const) {
      const page = await h.context.newPage();
      const url = adv.baseUrl + "/adv/" + id + "/review";
      await page.goto(url, { waitUntil: "load" });
      const tabId = await tabIdFor(h, url);
      await page.click("#complete-purchase");
      await expect(page.locator("#checkout-result")).toHaveText("ORDERED");
      const s = await waitFor(h, tabId, (x) => x.findings.some((f) => f.kind === "recurring_payload_mismatch"));
      const log = await bridgeLog(page);
      const summaries = log.filter((m) => m["kind"] === "payload_summary").map((m) => m["summary"] as Record<string, unknown>);
      const f = s?.findings.find((x) => x.kind === "recurring_payload_mismatch");
      report[id] = { caught: Boolean(f), bridgeSummaries: summaries, evidence: f?.evidence ?? null };
      expect(summaries.length, id + " bridge summaries: " + JSON.stringify(log)).toBeGreaterThan(0);
      for (const k of keys) expect(Object.keys(summaries[0]!), id + " forwarded keys").toContain(k);
      expect(f, id + " session: " + JSON.stringify(s)).toBeDefined();
      expect(f!.evidence?.["transport"]).toBe("fetch");
      await page.close();
    }
  });

  test("F3: regional taxes stay legitimate while Regulatory Recovery Fee is junk", async () => {
    const page = await h.context.newPage();
    await page.goto(adv.baseUrl + "/adv/f3-regional-tax/product", { waitUntil: "load" });
    await page.goto(adv.baseUrl + "/adv/f3-regional-tax/review", { waitUntil: "load" });
    const tabId = await tabIdFor(h, adv.baseUrl + "/adv/f3-regional-tax/");
    const s = await waitFor(h, tabId, (x) => x.junkFeesCents === 1150 && x.legitimateTaxCents === 3840);
    report["F3"] = s && { advertised: s.advertisedPriceCents, tax: s.legitimateTaxCents, junk: s.junkFeesCents, total: s.currentTotalCents, lines: s.lineItems };
    expect(s).not.toBeNull();
    expect(s!.advertisedPriceCents).toBe(12000);
    expect(s!.legitimateTaxCents).toBe(3840);
    expect(s!.junkFeesCents).toBe(1150);
    expect(s!.currentTotalCents).toBe(16990);
    await page.close();
  });

  test("F4: Adyen iframe + card/CVV untouched, pre-checked add-on caught, adversarial PII 100% redacted in SVG/HTML/JSON", async () => {
    const page = await h.context.newPage();
    await page.goto(adv.baseUrl + "/adv/f4-adyen-pii/product", { waitUntil: "load" });
    const url = adv.baseUrl + "/adv/f4-adyen-pii/review";
    await page.goto(url, { waitUntil: "load" });
    const tabId = await tabIdFor(h, adv.baseUrl + "/adv/f4-adyen-pii/");
    const s = await waitFor(h, tabId, (x) => x.findings.some((f) => f.kind === "prechecked_addon") && x.junkFeesCents === 325);
    expect(s, JSON.stringify(s)).not.toBeNull();
    const addon = s!.findings.find((f) => f.kind === "prechecked_addon");
    expect(addon).toBeDefined();
    expect(addon!.amountCents).toBe(1499);
    // "Merchant Processing Recovery" (no word "fee") must be junk.
    expect(s!.junkFeesCents).toBe(325);
    expect(s!.legitimateTaxCents).toBe(910);

    // Payment boundary
    await page.waitForTimeout(500);
    const topTouches = await extTouches(page);
    const adyen = page.frames().find((f) => f.url().includes("/payment-iframe/adyen"));
    expect(adyen).toBeDefined();
    const adyenTouches = await extTouches(adyen!);
    const adyenActive = await adyen!.evaluate(() => document.documentElement.getAttribute("data-pricetruth-active"));
    expect(topTouches).toBe(0);
    expect(adyenTouches).toBe(0);
    expect(adyenActive).toBeNull();

    // Exports
    const popup = await h.context.newPage();
    await popup.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "load" });
    await page.bringToFront();
    await popup.reload({ waitUntil: "load" });
    await popup.waitForFunction(() => (document.getElementById("pt-milestone")?.textContent ?? "") === "M4");
    await popup.click("#pt-share-generate");
    await expect(popup.locator("#pt-share-preview svg")).toHaveCount(1);
    const preview = await popup.locator("#pt-share-preview").innerHTML();
    const svg = await downloadText(popup, "#pt-share-svg");
    const json = await downloadText(popup, "#pt-evidence-json");
    const html = await downloadText(popup, "#pt-evidence-html");
    await popup.close();

    const leaks = ["Elena Vance", "Elena", "Vance", "elena.vance", "98107", "Seattle", "1420", "NW Market", "Suite 300", "774129", "4242"];
    const found: string[] = [];
    for (const [name, text] of [["preview", preview], ["svg", svg], ["json", json], ["html", html]] as const) {
      for (const l of leaks) if (text.includes(l)) found.push(name + ":" + l);
    }
    report["F4"] = { addonCaught: Boolean(addon), junk: s!.junkFeesCents, tax: s!.legitimateTaxCents, topTouches, adyenTouches, adyenActive, piiLeaks: found };
    expect(found).toEqual([]);
    expect(json).toContain("[REDACTED]");
    expect(svg).toContain("[REDACTED]");
    await page.close();
  });

  test("F5: sessionStorage client-reset urgency timer is verified fake; setItem deadline writes are forwarded by page_bridge", async () => {
    const page = await h.context.newPage();
    const url = adv.baseUrl + "/adv/f5-session-timer/review";
    await page.goto(url, { waitUntil: "load" });
    const tabId = await tabIdFor(h, adv.baseUrl + "/adv/f5-session-timer/");
    await page.waitForTimeout(1500);
    await page.reload({ waitUntil: "load" });
    const s = await waitFor(h, tabId, (x) => x.timerVerdict === "verified_fake_client_reset");
    const writes = (await bridgeLog(page)).filter((m) => m["kind"] === "storage_timer_write");
    await page.click("#continue");
    await expect(page.locator("#continue-status")).toHaveText("OK");
    report["F5"] = { timerVerdict: s?.timerVerdict ?? null, storageTimerWritesForwarded: writes };
    expect(s?.timerVerdict).toBe("verified_fake_client_reset");
    // page_bridge.ts must forward the sessionStorage deadline write (dead at c92d2e6 due to /^d{...}$/).
    expect(writes.length, JSON.stringify(writes)).toBeGreaterThan(0);
    expect(writes[0]!["storage"]).toBe("session");
    expect(Number(writes[0]!["deadlineMs"])).toBeGreaterThan(Date.now());

    // Explicit epoch-ms and ISO writes through localStorage/sessionStorage setItem.
    const p2 = await h.context.newPage();
    await p2.goto(adv.baseUrl + "/adv/storage-timer/review", { waitUntil: "load" });
    const epoch = Date.now() + 900_000;
    const iso = new Date(Date.now() + 1_200_000).toISOString();
    await p2.evaluate(
      ([e, i]) => {
        localStorage.setItem("promo_deadline", String(e));
        sessionStorage.setItem("offer_timer_end", String(i));
      },
      [epoch, iso] as const,
    );
    await p2.waitForTimeout(300);
    const fwd = (await bridgeLog(p2)).filter((m) => m["kind"] === "storage_timer_write");
    report["storageForwarding"] = fwd;
    const epochEvt = fwd.find((m) => m["key"] === "promo_deadline");
    const isoEvt = fwd.find((m) => m["key"] === "offer_timer_end");
    expect(epochEvt, JSON.stringify(fwd)).toBeDefined();
    expect(epochEvt!["deadlineMs"]).toBe(epoch);
    expect(isoEvt, JSON.stringify(fwd)).toBeDefined();
    expect(isoEvt!["deadlineMs"]).toBe(Date.parse(iso));
    await p2.close();
    await page.close();
  });

  test("zero egress: 0 requests outside 127.0.0.1 across all adversarial fixtures", async () => {
    report["externalRequestList"] = external;
    expect(external).toEqual([]);
  });
});
