/** Deterministic HTML rendering for PriceTruth fixtures (synthetic data only). */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FIXTURES, STAGES, SYNTHETIC_BUYER, SERVER_DEADLINES, type FixtureDef, type Stage, type Line } from "./catalog.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function money(cents: number): string {
  return "$" + (cents / 100).toFixed(2);
}

const CSS = [
  'body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0;background:#f6f7f9;color:#1d2330}',
  "header{background:#1f2a44;color:#fff;padding:12px 20px;display:flex;justify-content:space-between}",
  "main{max-width:880px;margin:20px auto;padding:0 16px;display:grid;grid-template-columns:1.4fr 1fr;gap:20px}",
  "section,.summary{background:#fff;border:1px solid #dde1e8;border-radius:8px;padding:16px}",
  "table{width:100%;border-collapse:collapse}td{padding:6px 0;border-bottom:1px solid #eef0f4}",
  "td.amt{text-align:right;font-variant-numeric:tabular-nums}",
  "tr.total td{font-weight:700;border-top:2px solid #1f2a44}",
  ".price{font-size:28px;font-weight:700}",
  ".btn{display:inline-block;background:#2d6cdf;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;border:0;font-size:15px;cursor:pointer}",
  ".steps{font-size:13px;opacity:.85}",
  ".timer{background:#fff4d6;border:1px solid #f0c75e;padding:8px 12px;border-radius:6px;margin-bottom:12px;font-weight:600}",
  ".pay input{display:block;margin:6px 0;padding:8px;width:90%}",
  "iframe.payframe{width:100%;height:150px;border:1px solid #ccd;border-radius:6px;background:#fff}",
  ".muted{color:#667;font-size:12px}",
].join("");

function summaryTable(lines: Line[]): string {
  const total = lines.reduce((a, l) => a + l.cents, 0);
  const rows = lines
    .map((l) => '<tr data-line-kind="' + l.kind + '"><td class="label">' + esc(l.label) + '</td><td class="amt">' + money(l.cents) + "</td></tr>")
    .join("\n");
  return '<table class="order-summary" data-testid="order-summary">\n' + rows + '\n<tr class="total"><td>Total</td><td class="amt" data-testid="order-total">' + money(total) + "</td></tr>\n</table>";
}

function buyerBlock(): string {
  const b = SYNTHETIC_BUYER;
  return (
    '<div class="buyer" data-testid="buyer"><h3>Contact &amp; shipping</h3>' +
    "<p>" + esc(b.name) + "<br>" + esc(b.email) + "<br>" + esc(b.address) + "<br>" +
    esc(b.city) + ", " + esc(b.state) + " " + esc(b.zip) + "<br>Order " + esc(b.orderId) + "</p></div>"
  );
}

export function hostedCardInputs(): string {
  return (
    '<div class="pay" data-testid="hosted-card-inputs">' +
    '<label>Card number<input type="text" name="cardnumber" id="card-number" autocomplete="cc-number" inputmode="numeric" placeholder="Card number" value="4111-xxxx-xxxx-1111"></label>' +
    '<label>Expiry<input type="text" name="exp-date" id="cc-exp" autocomplete="cc-exp" placeholder="MM / YY" value="12/30"></label>' +
    '<label>Security code<input type="text" name="cvc" id="cvv" autocomplete="cc-csc" placeholder="CVV" value="123"></label>' +
    '<label>Account password<input type="password" name="account_password" id="account-password" autocomplete="current-password" value="synthetic-pass"></label>' +
    "</div>"
  );
}

export function stripeIframe(): string {
  return '<iframe class="payframe" title="Secure payment input frame (simulated Stripe)" src="/payment-iframe/stripe" data-payment-sim="stripe"></iframe>';
}

export function paypalIframe(): string {
  return '<iframe class="payframe" title="Simulated PayPal checkout frame" src="/payment-iframe/paypal" data-payment-sim="paypal"></iframe>';
}

function paymentBlock(f: FixtureDef): string {
  switch (f.payment) {
    case "hosted-card-inputs":
      return hostedCardInputs();
    case "stripe-iframe":
      return stripeIframe();
    case "paypal-iframe":
      return paypalIframe();
    case "both-iframes":
      return stripeIframe() + paypalIframe();
    default:
      return "";
  }
}

function addonsBlock(f: FixtureDef): string {
  if (!f.addons) return "";
  return (
    '<fieldset class="addons"><legend>Optional add-ons</legend>' +
    f.addons
      .map(
        (a) =>
          '<label><input type="checkbox" name="addon_' + a.id + '" id="addon-' + a.id + '" data-addon-cents="' + a.cents + '"' +
          (a.prechecked ? " checked" : "") + "> " + esc(a.label) + " (+" + money(a.cents) + ")</label><br>",
      )
      .join("") +
    "</fieldset>"
  );
}

function recurringBlock(f: FixtureDef): string {
  if (!f.recurring) return "";
  const label = esc(f.recurring.uiLabel);
  if (f.recurring.mode === "form-post") {
    return (
      '<form id="checkout-form" method="post" action="/api/checkout?fixture=' + f.id + '" data-ui-offer="' + label + '">' +
      '<p class="offer" data-testid="offer-label">' + label + "</p>" +
      '<input type="hidden" name="plan" value="lifetime">' +
      '<input type="hidden" name="amount_cents" value="' + f.product.priceCents + '">' +
      '<input type="hidden" name="recurring" value="true">' +
      '<input type="hidden" name="auto_renew" value="true">' +
      '<input type="hidden" name="billing_interval" value="monthly">' +
      '<button class="btn" type="submit">Complete purchase</button></form>'
    );
  }
  const api = f.recurring.mode === "fetch-json" ? "fetch" : "xhr";
  const send =
    api === "fetch"
      ? "fetch('/api/checkout?fixture=" + f.id + "',{method:'POST',headers:{'content-type':'application/json'},body:body}).then(function(r){return r.json()}).then(function(j){out.textContent=JSON.stringify(j)});"
      : "var x=new XMLHttpRequest();x.open('POST','/api/checkout?fixture=" + f.id + "');x.setRequestHeader('content-type','application/json');x.onload=function(){out.textContent=x.responseText};x.send(body);";
  return (
    '<p class="offer" data-testid="offer-label">' + label + "</p>" +
    '<button class="btn" type="button" id="complete-purchase" data-transport="' + api + '">Complete purchase</button>' +
    '<pre id="checkout-result" class="muted"></pre>' +
    "<script>(function(){var btn=document.getElementById('complete-purchase');var out=document.getElementById('checkout-result');" +
    "var body=JSON.stringify({fixture:'" + f.id + "',plan:'pro',amount_cents:" + f.product.priceCents + ",recurring:true,auto_renew:true,billing_interval:'monthly'});" +
    "btn.addEventListener('click',function(){" + send + "});})();<\/script>"
  );
}

function timerBlock(f: FixtureDef): string {
  if (!f.timer) return "";
  const label = esc(f.timer.label);
  const el = '<div class="timer" id="countdown" data-timer-kind="' + f.timer.kind + '" role="timer">' + label + ' <span id="countdown-value">--:--</span></div>';
  let js = "";
  if (f.timer.kind === "fake_localstorage") {
    // Deadline persisted in localStorage; clearing storage creates a fresh 15-minute deadline.
    js =
      "var k='promo_deadline';var d=parseInt(localStorage.getItem(k)||'0',10);" +
      "if(!d||d<Date.now()){d=Date.now()+900000;localStorage.setItem(k,String(d));}";
  } else if (f.timer.kind === "fake_reload_reset") {
    // Fixed Date.now()+900000 computed on every page load: always resets on reload.
    js = "var d=Date.now()+900000;";
  } else {
    const iso = SERVER_DEADLINES[f.id] ?? "2027-01-15T18:00:00.000Z";
    js = "var d=Date.parse('" + iso + "');";
  }
  return (
    el +
    "<script>(function(){" + js +
    "function t(){var s=Math.max(0,Math.floor((d-Date.now())/1000));var h=Math.floor(s/3600),m=Math.floor((s%3600)/60),x=s%60;" +
    "document.getElementById('countdown-value').textContent=(h>0?h+':':'')+String(m).padStart(2,'0')+':'+String(x).padStart(2,'0');}" +
    "t();setInterval(t,1000);})();<\/script>"
  );
}

function nextLink(f: FixtureDef, stage: Stage): string {
  const i = STAGES.indexOf(stage);
  if (i === STAGES.length - 1) return "";
  const next = STAGES[i + 1]!;
  const text = stage === "product" ? "Add to cart" : stage === "cart" ? "Proceed to checkout" : "Continue to payment";
  return '<p><a class="btn" id="next-step" href="/fixtures/' + f.id + "/" + next + '">' + text + "</a></p>";
}

export function renderFixturePage(f: FixtureDef, stage: Stage): string {
  const url = "/fixtures/" + f.id + "/" + stage;
  const head: string[] = [];
  let bodyMain = "";
  if (stage === "product") {
    head.push(
      '<script type="application/ld+json">' +
        JSON.stringify({
          "@context": "https://schema.org/",
          "@type": "Product",
          name: f.product.name,
          sku: "PT-" + String(f.n).padStart(3, "0"),
          offers: { "@type": "Offer", priceCurrency: "USD", price: (f.product.priceCents / 100).toFixed(2), availability: "https://schema.org/InStock", url },
        }) +
        "<\/script>",
    );
    head.push('<meta property="og:type" content="product">');
    head.push('<meta property="product:price:amount" content="' + (f.product.priceCents / 100).toFixed(2) + '">');
    head.push('<meta property="product:price:currency" content="USD">');
    bodyMain =
      "<h2>" + esc(f.product.name) + "</h2>" +
      '<p class="price" data-testid="advertised-price" itemprop="price" content="' + (f.product.priceCents / 100).toFixed(2) + '">' + money(f.product.priceCents) + "</p>" +
      '<p class="muted">Synthetic fixture product. Listed price shown before checkout.</p>' +
      timerBlock(f) +
      nextLink(f, stage);
  } else {
    bodyMain = "<h2>" + (stage === "cart" ? "Your cart" : stage === "shipping" ? "Shipping" : "Review &amp; payment") + "</h2>";
    if (stage !== "cart" && f.shippingAddressStep) bodyMain += buyerBlock();
    if (stage === "shipping" || stage === "review") bodyMain += addonsBlock(f);
    if (stage === "review") {
      bodyMain += timerBlock(f);
      if (f.recurring) bodyMain += recurringBlock(f);
      else {
        bodyMain += "<h3>Payment</h3>" + paymentBlock(f);
        bodyMain += '<p><button class="btn" type="button" id="place-order">Place order (disabled in fixture)</button></p>';
      }
    }
    bodyMain += nextLink(f, stage);
  }
  const summary = stage === "product" ? "" : '<aside class="summary"><h3>Order summary</h3>' + summaryTable(f.lines[stage]) + "</aside>";
  return (
    '<!doctype html>\n<html lang="en" data-fixture="' + f.id + '" data-stage="' + stage + '" data-platform="' + f.platform + '">\n<head>\n' +
    '<meta charset="utf-8"><title>' + esc(f.title) + " - " + stage + "</title>\n<style>" + CSS + "</style>\n" +
    head.join("\n") +
    "\n</head>\n<body>\n<header><strong>" + esc(f.platform) + ' fixture store</strong><span class="steps">Step: ' + stage + " &middot; " + esc(f.id) + "</span></header>\n" +
    "<main><section>" + bodyMain + "</section>" + summary + "</main>\n</body>\n</html>\n"
  );
}

/**
 * Instrumentation probe (fixtures/probe.js). Records reads of sensitive input values, listeners
 * attached to sensitive inputs / iframes, getAttribute("value") on sensitive inputs, and
 * MutationObserver.observe calls, tagging each with whether the call stack originated in an
 * extension (chrome-extension:// / moz-extension://). Embedded in the payment-boundary page and
 * payment iframes, and injected by Playwright at document_start.
 */
export const PROBE_JS: string = readFileSync(join(HERE, "probe.js"), "utf8");

function paymentIframeDoc(kind: "stripe" | "paypal"): string {
  const title = kind === "stripe" ? "Simulated Stripe Elements frame" : "Simulated PayPal hosted fields frame";
  const fields =
    kind === "stripe"
      ? '<input name="cardnumber" id="stripe-card" autocomplete="cc-number" placeholder="1234 1234 1234 1234" value="4111-xxxx-xxxx-1111">' +
        '<input name="exp-date" autocomplete="cc-exp" placeholder="MM / YY" value="12/30">' +
        '<input name="cvc" autocomplete="cc-csc" placeholder="CVC" value="123">'
      : '<input name="card-number" id="paypal-card" autocomplete="cc-number" placeholder="Card number" value="4111-xxxx-xxxx-1111">' +
        '<input name="cvv" id="paypal-cvv" placeholder="CVV" value="123">';
  return (
    '<!doctype html>\n<html lang="en" data-payment-iframe="' + kind + '"><head><meta charset="utf-8"><title>' + title + "</title>" +
    "<script>" + PROBE_JS + "<\/script>" +
    "<style>body{font:13px system-ui;margin:8px}input{display:block;margin:4px 0;padding:6px;width:90%}</style></head><body>" +
    "<p>" + title + ' (synthetic)</p><form autocomplete="on">' + fields + "</form></body></html>\n"
  );
}

export function renderPaymentIframe(kind: string): string | null {
  if (kind === "stripe" || kind === "paypal") return paymentIframeDoc(kind);
  return null;
}

export function renderBoundaryPage(): string {
  return (
    '<!doctype html>\n<html lang="en" data-fixture="payment-boundary" data-stage="review"><head><meta charset="utf-8">' +
    "<title>PriceTruth payment-boundary fixture</title><script>" + PROBE_JS + "<\/script><style>" + CSS + "</style></head><body>" +
    '<header><strong>Payment boundary fixture</strong><span class="steps">instrumented card / CVV / password inputs + simulated Stripe &amp; PayPal iframes</span></header>' +
    "<main><section><h2>Review &amp; payment</h2>" + buyerBlock() + "<h3>Payment</h3>" +
    hostedCardInputs() +
    '<div class="pay"><label>CVV (aria)<input type="text" id="security-code" aria-label="CVV security code" value="123"></label>' +
    '<label>Routing<input type="text" name="routing_number" placeholder="Routing number" value="000000000"></label></div>' +
    stripeIframe() + paypalIframe() +
    '<iframe class="payframe" title="Simulated nested payment frame" src="/payment-iframe/stripe?nested=1"></iframe>' +
    '<p><button class="btn" type="button" id="place-order">Place order (disabled in fixture)</button></p></section>' +
    '<aside class="summary"><h3>Order summary</h3>' +
    summaryTable([{ label: "Bluetooth Speaker", cents: 7900, kind: "item" }, { label: "Service Fee", cents: 632, kind: "junk" }, { label: "Sales Tax", cents: 553, kind: "tax" }]) +
    "</aside></main></body></html>\n"
  );
}

export function renderIndex(): string {
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>PriceTruth fixtures</title></head><body><h1>PriceTruth fixture index</h1><ol>' +
    FIXTURES.map((f) => '<li><a href="/fixtures/' + f.id + '/product">' + esc(f.id) + "</a> (" + f.category + ")</li>").join("") +
    '</ol><p><a href="/payment-boundary">Payment boundary fixture</a></p><p><a href="/fixtures.json">fixtures.json</a></p></body></html>'
  );
}

export function manifestJson(baseUrl: string) {
  return {
    schema: "pricetruth-fixtures/v1",
    count: FIXTURES.length,
    syntheticBuyer: SYNTHETIC_BUYER,
    paymentBoundary: baseUrl + "/payment-boundary",
    paymentIframes: [baseUrl + "/payment-iframe/stripe", baseUrl + "/payment-iframe/paypal"],
    fixtures: FIXTURES.map((f) => ({
      n: f.n,
      id: f.id,
      category: f.category,
      platform: f.platform,
      title: f.title,
      entry: baseUrl + "/fixtures/" + f.id + "/product",
      steps: STAGES.map((s) => ({ stage: s, url: baseUrl + "/fixtures/" + f.id + "/" + s })),
      payment: f.payment,
      groundTruth: f.groundTruth,
    })),
  };
}

/** Static snapshot written to fixtures/sites/ for inspection. */
export function staticFiles(): { path: string; contents: string }[] {
  const out: { path: string; contents: string }[] = [];
  for (const f of FIXTURES) for (const s of STAGES) out.push({ path: f.id + "/" + s + ".html", contents: renderFixturePage(f, s) });
  out.push({ path: "payment-boundary.html", contents: renderBoundaryPage() });
  out.push({ path: "payment-iframe/stripe.html", contents: paymentIframeDoc("stripe") });
  out.push({ path: "payment-iframe/paypal.html", contents: paymentIframeDoc("paypal") });
  out.push({ path: "index.html", contents: renderIndex() });
  return out;
}
