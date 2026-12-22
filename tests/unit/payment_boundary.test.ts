import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { isPaymentFrame, isSensitivePaymentElement, isPaymentIframeElement, PAYMENT_DENYLIST, shouldExitFrame } from "../../src/shared/payment_boundary.ts";


/** Minimal Element stub (node env, no DOM library needed). */
function stub(tag: string, attrs: Record<string, string>, closestMatch: string[] = []): Element {
  return {
    tagName: tag.toUpperCase(),
    getAttribute: (n: string) => (n in attrs ? attrs[n]! : null),
    closest: (sel: string) => (closestMatch.includes(sel) ? ({} as Element) : null),
    matches: (sel: string) => closestMatch.includes(sel),
  } as unknown as Element;
}

describe("payment_denylist.json", () => {
  it("lists all required payment-processor domains", () => {
    for (const d of ["js.stripe.com", "hooks.stripe.com", "paypal.com", "assets.braintreegateway.com", "checkoutshopper-live.adyen.com", "js.authorize.net", "js.squareup.com", "pay.google.com", "applepay.cdn-apple.com"]) {
      expect(PAYMENT_DENYLIST.paymentFrameHosts).toContain(d);
    }
    expect(PAYMENT_DENYLIST.simulatedLocalPaymentFramePathPrefixes).toContain("/payment-iframe/");
    expect(PAYMENT_DENYLIST.simulatedLocalPaymentFrameHosts).toContain("payment-iframe.local");
  });

  it("is copied verbatim into dist/", () => {
    const a = readFileSync("rules/payment_denylist.json", "utf8");
    const b = readFileSync("dist/rules/payment_denylist.json", "utf8");
    expect(b).toBe(a);
  });
});

describe("isPaymentFrame", () => {
  it.each([
    "https://js.stripe.com/v3/",
    "https://hooks.stripe.com/redirect/authenticate",
    "https://www.paypal.com/smart/buttons",
    "https://paypal.com/checkoutnow",
    "https://assets.braintreegateway.com/web/3.0.0/html/hosted-fields-frame.html",
    "https://checkoutshopper-live.adyen.com/checkoutshopper/securedfields/",
    "https://js.authorize.net/v1/Accept.js",
    "https://js.squareup.com/v2/paymentform",
    "https://pay.google.com/gp/p/ui/payframe",
    "https://applepay.cdn-apple.com/jsapi/v1/apple-pay-sdk.js",
    "http://127.0.0.1:8787/payment-iframe/stripe",
    "http://localhost:8787/payment-iframe/paypal?nested=1",
    "http://payment-iframe.local/fields",
    "/payment-iframe/stripe",
  ])("flags payment frame %s", (url) => {
    expect(isPaymentFrame(url)).toBe(true);
  });

  it.each([
    "http://127.0.0.1:8787/fixtures/shopify-drip-08/review",
    "http://127.0.0.1:8787/payment-boundary",
    "https://shop.example.com/checkout",
    "https://notstripe.com/",
    "https://stripe.com.evil.example/",
    "https://mypaypal.com/",
    "",
  ])("does not flag non-payment frame %s", (url) => {
    expect(isPaymentFrame(url)).toBe(false);
  });

  it("content script early-exit decision follows isPaymentFrame", () => {
    expect(shouldExitFrame("http://127.0.0.1:8787/payment-iframe/stripe")).toBe(true);
    expect(shouldExitFrame("https://js.stripe.com/v3/elements")).toBe(true);
    expect(shouldExitFrame("http://127.0.0.1:8787/payment-boundary")).toBe(false);
  });
});

describe("isSensitivePaymentElement", () => {
  it("flags type=password", () => {
    expect(isSensitivePaymentElement(stub("input", { type: "password", name: "account" }))).toBe(true);
  });
  it.each(["cc-number", "cc-csc", "cc-exp", "cc-name", "section-pay cc-number"])("flags autocomplete=%s", (ac) => {
    expect(isSensitivePaymentElement(stub("input", { type: "text", autocomplete: ac }))).toBe(true);
  });
  it.each([
    ["name", "cardnumber"],
    ["id", "cvv"],
    ["aria-label", "CVV security code"],
    ["placeholder", "CVC"],
    ["name", "csc"],
    ["name", "iban"],
    ["name", "routing_number"],
    ["id", "ssn"],
    ["name", "exp-date"],
    ["id", "pan"],
  ])("flags %s=%s", (a, v) => {
    expect(isSensitivePaymentElement(stub("input", { type: "text", [a]: v }))).toBe(true);
  });
  it("flags inputs inside a payment container", () => {
    expect(isSensitivePaymentElement(stub("input", { type: "text", name: "x" }, ["[data-payment-element]"]))).toBe(true);
  });
  it.each([
    { type: "text", name: "shipping_city", autocomplete: "address-level2" },
    { type: "email", name: "email", autocomplete: "email" },
    { type: "checkbox", name: "addon_warranty" },
    { type: "text", name: "coupon_code" },
  ])("does not flag ordinary field %o", (attrs) => {
    expect(isSensitivePaymentElement(stub("input", attrs as Record<string, string>))).toBe(false);
  });
  it("does not flag non-field elements by label text", () => {
    expect(isSensitivePaymentElement(stub("div", { id: "card-summary" }))).toBe(false);
  });
  it("handles null", () => {
    expect(isSensitivePaymentElement(null)).toBe(false);
  });
});

describe("isPaymentIframeElement", () => {
  it("flags iframe with simulated payment src", () => {
    expect(isPaymentIframeElement(stub("iframe", { src: "/payment-iframe/stripe" }))).toBe(true);
  });
  it("flags iframe with processor src", () => {
    expect(isPaymentIframeElement(stub("iframe", { src: "https://js.stripe.com/v3/" }))).toBe(true);
  });
  it("ignores non-iframe elements", () => {
    expect(isPaymentIframeElement(stub("div", { src: "/payment-iframe/stripe" }))).toBe(false);
  });
});

describe("payment_denylist.json — public-store helper CDN & wallet frames (P0)", () => {
  it("lists all added Stripe helper CDN, hCaptcha, and wallet/BNPL hosts", () => {
    for (const d of [
      "stripecdn.com",
      "stripe.network",
      "hcaptcha.com",
      "shopifycs.com",
      "shop.app",
      "klarna.com",
      "afterpay.com",
      "checkout.com",
    ]) {
      expect(PAYMENT_DENYLIST.paymentFrameHosts).toContain(d);
    }
  });

  it.each([
    "https://b.stripecdn.com/stripethirdparty-srv/assets/v31.6/ApplePay.html",
    "https://b.stripecdn.com/stripethirdparty-srv/assets/v31.6/GooglePay.html",
    "https://b.stripecdn.com/stripethirdparty-srv/assets/v31.6/HCaptchaInvisible.html",
    "https://m.stripecdn.com/assets/frame.html",
    "https://m.stripe.network/inner.html",
    "https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html",
    "https://hcaptcha.com/checksiteconfig",
    "https://checkout.shopifycs.com/number",
    "https://pay.shop.app/checkout",
    "https://js.klarna.com/web-sdk/v1/klarna.html",
    "https://portal.afterpay.com/checkout",
    "https://js.checkout.com/frames/v2/card.html",
  ])("flags helper/wallet frame %s", (url) => {
    expect(isPaymentFrame(url)).toBe(true);
    expect(shouldExitFrame(url, { isChildFrame: true, referrer: "https://barefootbuttons.com/cart/" })).toBe(true);
  });

  it("exits about:blank child frames whose referrer is a helper payment frame", () => {
    expect(
      shouldExitFrame("about:blank", {
        isChildFrame: true,
        referrer: "https://b.stripecdn.com/stripethirdparty-srv/assets/v31.6/HCaptchaInvisible.html",
      }),
    ).toBe(true);
  });
});
