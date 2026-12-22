import { describe, it, expect } from "vitest";
import {
  detectStage,
  extractSummary,
  findOpenCartDrawer,
  isAllowedSameOriginCheckoutFrame,
  isNavOrChrome,
  isUnselectedOptionRow,
} from "../../src/content/price_observer.ts";
import { isEligibleForUrgencyVerification } from "../../src/content/urgency_verifier.ts";
import { applySnapshot } from "../../src/shared/funnel_state.ts";

interface MiniNode {
  nodeType: number;
  nodeValue?: string;
  tagName?: string;
  attrs?: Record<string, string>;
  checked?: boolean;
  selected?: boolean;
  type?: string;
  style?: Record<string, string>;
  parentElement: MiniEl | null;
  childNodes: MiniNode[];
  children: MiniEl[];
  ownerDocument?: MiniDoc;
}

class MiniEl implements MiniNode {
  nodeType = 1;
  tagName: string;
  attrs: Record<string, string>;
  checked: boolean;
  selected: boolean;
  type: string;
  style: Record<string, string> = {};
  parentElement: MiniEl | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument?: MiniDoc;

  constructor(
    tag: string,
    attrs: Record<string, string> = {},
    children: Array<MiniEl | string> = [],
    opts: { checked?: boolean; selected?: boolean; style?: Record<string, string> } = {},
  ) {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.type = (attrs["type"] || "").toLowerCase();
    this.checked = Boolean(opts.checked);
    this.selected = Boolean(opts.selected);
    if (opts.style) this.style = { ...opts.style };
    for (const c of children) {
      if (typeof c === "string") {
        this.childNodes.push({ nodeType: 3, nodeValue: c, parentElement: this, childNodes: [], children: [] });
      } else {
        c.parentElement = this;
        this.childNodes.push(c);
      }
    }
  }

  get children(): MiniEl[] {
    return this.childNodes.filter((n): n is MiniEl => n.nodeType === 1);
  }

  get classList(): { contains: (c: string) => boolean } {
    const classes = (this.attrs["class"] || "").split(/\s+/).filter(Boolean);
    return { contains: (c: string) => classes.includes(c) };
  }

  get nextElementSibling(): MiniEl | null {
    if (!this.parentElement) return null;
    const kids = this.parentElement.children;
    const idx = kids.indexOf(this);
    return idx >= 0 && idx + 1 < kids.length ? kids[idx + 1]! : null;
  }

  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name]! : null;
  }

  hasAttribute(name: string): boolean {
    return name in this.attrs;
  }

  contains(other: MiniEl | null): boolean {
    let cur: MiniEl | null = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selectorList: string): boolean {
    return selectorList.split(",").some((s) => this.matchesSingle(s.trim()));
  }

  private matchesSingle(sel: string): boolean {
    if (!sel) return false;
    // Handle direct child combinator like "dl > div"
    if (sel.includes(">")) {
      const parts = sel.split(">").map((p) => p.trim());
      if (parts.length === 2) {
        return this.matchesSingle(parts[1]!) && Boolean(this.parentElement?.matchesSingle(parts[0]!));
      }
    }
    // Handle pseudo-class :checked
    let s = sel;
    if (s.endsWith(":checked")) {
      if (!this.checked) return false;
      s = s.slice(0, -":checked".length);
    }
    // Attribute selector [attr="val"] or [attr*="val" i] or [attr]
    const attrMatches: Array<{ name: string; op?: string; val?: string; ci?: boolean }> = [];
    s = s.replace(/\[([a-z0-9_-]+)(?:(\*)?=["']([^"']+)["'](\s*i)?)?\]/gi, (_m, name, op, val, ci) => {
      attrMatches.push({ name: String(name), op: op ? "*" : val !== undefined ? "=" : undefined, val, ci: Boolean(ci) });
      return "";
    });
    for (const am of attrMatches) {
      const v = this.getAttribute(am.name);
      if (v === null) return false;
      if (am.op === "=") {
        const a = am.ci ? v.toLowerCase() : v;
        const b = am.ci ? (am.val ?? "").toLowerCase() : (am.val ?? "");
        if (a !== b) return false;
      } else if (am.op === "*") {
        const a = am.ci ? v.toLowerCase() : v;
        const b = am.ci ? (am.val ?? "").toLowerCase() : (am.val ?? "");
        if (!a.includes(b)) return false;
      }
    }
    // Class / id / tag
    const classMatches = Array.from(s.matchAll(/\.([a-z0-9_-]+)/gi)).map((m) => m[1]!);
    const idMatch = /#([a-z0-9_-]+)/i.exec(s)?.[1] ?? null;
    const tagPart = s.replace(/\.[a-z0-9_-]+/gi, "").replace(/#[a-z0-9_-]+/gi, "").trim();
    if (tagPart && this.tagName !== tagPart.toUpperCase()) return false;
    if (idMatch && this.getAttribute("id") !== idMatch) return false;
    for (const cls of classMatches) {
      if (!this.classList.contains(cls)) return false;
    }
    return true;
  }

  closest(sel: string): MiniEl | null {
    let cur: MiniEl | null = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(sel: string): MiniEl[] {
    const out: MiniEl[] = [];
    const visit = (el: MiniEl): void => {
      for (const c of el.children) {
        if (c.matches(sel)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  querySelector(sel: string): MiniEl | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

interface MiniDoc {
  documentElement: MiniEl;
  body: MiniEl;
  querySelector: (sel: string) => MiniEl | null;
  querySelectorAll: (sel: string) => MiniEl[];
  getElementById: (id: string) => MiniEl | null;
}

function makeDoc(bodyChildren: MiniEl[], htmlAttrs: Record<string, string> = {}): { doc: Document; all: Element[] } {
  const body = new MiniEl("body", {}, bodyChildren);
  const html = new MiniEl("html", htmlAttrs, [body]);
  const doc: MiniDoc = {
    documentElement: html,
    body,
    querySelector: (sel) => html.querySelector(sel),
    querySelectorAll: (sel) => html.querySelectorAll(sel),
    getElementById: (id) => html.querySelector("#" + id),
  };
  const all: MiniEl[] = [];
  const attach = (el: MiniEl): void => {
    el.ownerDocument = doc;
    all.push(el);
    for (const c of el.children) attach(c);
  };
  attach(html);
  return { doc: doc as unknown as Document, all: all as unknown as Element[] };
}

describe("Fix 2 — Cart Precision: nav/chrome, promo links, and unselected upsells", () => {
  it("excludes <header>/<nav>/<footer> promo links like Brooklinen 'Gifts Under $150' and Bookshop 'Ebooks Under $4'", () => {
    const { doc, all } = makeDoc([
      new MiniEl("header", {}, [
        new MiniEl("nav", {}, [
          new MiniEl("ul", {}, [
            new MiniEl("li", {}, [new MiniEl("a", { href: "/gifts" }, ["Gifts Under $150"])]),
            new MiniEl("li", {}, [new MiniEl("a", { href: "/ebooks" }, ["Ebooks Under $4"])]),
          ]),
        ]),
      ]),
      new MiniEl("main", {}, [
        new MiniEl("ul", { class: "cart-items" }, [
          new MiniEl("li", { class: "line-item" }, [
            new MiniEl("span", { class: "label" }, ["Support Indies Tote Bag"]),
            new MiniEl("span", { class: "price" }, ["$20.50"]),
          ]),
          new MiniEl("li", {}, [new MiniEl("a", { href: "/promo" }, ["Free shipping on orders over $75"])]),
        ]),
        new MiniEl("div", { class: "totals" }, [
          new MiniEl("span", {}, ["Total"]),
          new MiniEl("span", {}, ["$20.50"]),
        ]),
      ]),
    ]);

    const res = extractSummary(all, doc);
    expect(res.totalCents).toBe(2050);
    expect(res.lines).toEqual([{ label: "Support Indies Tote Bag", amountCents: 2050 }]);
  });

  it("allows cart drawers mounted inside <header> while still excluding <nav> links", () => {
    const navLink = new MiniEl("li", {}, [new MiniEl("a", { href: "/gifts" }, ["Gifts Under $150"])]);
    const drawerRow = new MiniEl("div", { class: "totals" }, [
      new MiniEl("span", {}, ["Subtotal"]),
      new MiniEl("span", {}, ["$112.00"]),
    ]);
    makeDoc([
      new MiniEl("header", {}, [
        new MiniEl("nav", {}, [new MiniEl("ul", {}, [navLink])]),
        new MiniEl("div", { class: "cart-drawer", role: "dialog" }, [drawerRow, new MiniEl("button", {}, ["Checkout"])]),
      ]),
    ]);
    expect(isNavOrChrome(navLink as unknown as Element)).toBe(true);
    expect(isNavOrChrome(drawerRow as unknown as Element)).toBe(false);
  });

  it("skips unselected radio/checkbox/option upsells (Namecheap) while keeping pre-checked add-ons", () => {
    const unselectedMonthly = new MiniEl("li", {}, [
      new MiniEl("input", { type: "radio", name: "billing" }, [], { checked: false }),
      new MiniEl("span", {}, ["Monthly $78.88"]),
    ]);
    const unselectedQuarterly = new MiniEl("li", {}, [
      new MiniEl("input", { type: "radio", name: "billing" }, [], { checked: false }),
      new MiniEl("span", {}, ["Quarterly $236.64"]),
    ]);
    const unselectedYearly = new MiniEl("li", {}, [
      new MiniEl("input", { type: "radio", name: "billing" }, [], { checked: false }),
      new MiniEl("span", {}, ["Yearly $946.56"]),
    ]);
    const precheckedAddon = new MiniEl("li", {}, [
      new MiniEl("input", { type: "checkbox", name: "protection" }, [], { checked: true }),
      new MiniEl("span", {}, ["Shipping Protection Fee"]),
      new MiniEl("span", {}, ["$4.99"]),
    ]);
    const { doc, all } = makeDoc([
      new MiniEl("main", {}, [
        new MiniEl("ul", {}, [
          new MiniEl("li", {}, [new MiniEl("span", {}, ["pricetruth-demo-2026.com"]), new MiniEl("span", {}, ["$12.28"])]),
          unselectedMonthly,
          unselectedQuarterly,
          unselectedYearly,
          precheckedAddon,
        ]),
      ]),
    ]);

    expect(isUnselectedOptionRow(unselectedMonthly as unknown as Element)).toBe(true);
    expect(isUnselectedOptionRow(precheckedAddon as unknown as Element)).toBe(false);

    const res = extractSummary(all, doc);
    expect(res.lines.map((l) => l.label)).toEqual(["pricetruth-demo-2026.com", "Shipping Protection Fee"]);
    expect(res.lines.reduce((s, l) => s + l.amountCents, 0)).toBe(1727);
  });
});

describe("Fix 3 — Stage Detection & SPA Cart Drawers", () => {
  it("detects /us/en/shoppingcart/ (IKEA), /shopping_cart (Adafruit), and /shopping-bag as cart", () => {
    const { doc } = makeDoc([new MiniEl("main", {}, [])]);
    expect(detectStage(doc, "/us/en/shoppingcart/")).toBe("cart");
    expect(detectStage(doc, "/shopping_cart")).toBe("cart");
    expect(detectStage(doc, "/shopping-bag")).toBe("cart");
    expect(detectStage(doc, "/checkout-external")).toBe("review");
  });

  it("detects an open SPA cart drawer (Allbirds /?openCartDrawer=true) as cart stage", () => {
    const { doc } = makeDoc([
      new MiniEl("div", { class: "cart-drawer", role: "dialog" }, [
        new MiniEl("h2", {}, ["Your Cart (1)"]),
        new MiniEl("div", { class: "totals" }, [
          new MiniEl("span", {}, ["Subtotal"]),
          new MiniEl("span", {}, ["$112.00"]),
        ]),
        new MiniEl("button", {}, ["Proceed to Checkout"]),
      ]),
    ]);
    expect(findOpenCartDrawer(doc, "?openCartDrawer=true")).not.toBeNull();
    expect(detectStage(doc, "/", "?openCartDrawer=true")).toBe("cart");
  });

  it("ignores hidden cart drawers", () => {
    const { doc } = makeDoc([
      new MiniEl("div", { class: "cart-drawer", role: "dialog", "aria-hidden": "true" }, [
        new MiniEl("h2", {}, ["Your Cart (0)"]),
        new MiniEl("span", {}, ["Subtotal $0.00"]),
        new MiniEl("button", {}, ["Checkout"]),
      ]),
    ]);
    expect(findOpenCartDrawer(doc, "")).toBeNull();
  });
});

describe("Fix 4 — Same-Origin Non-Payment Checkout Iframes", () => {
  it("allows top frame and same-origin /checkout-external iframe, but blocks cross-origin and payment frames", () => {
    const topWin = { location: { href: "https://www.eventbrite.com/e/123", origin: "https://www.eventbrite.com", pathname: "/e/123" } } as unknown as Window;
    (topWin as unknown as { top: Window }).top = topWin;
    expect(isAllowedSameOriginCheckoutFrame(topWin)).toBe(true);

    const sameOriginCheckout = {
      top: topWin,
      location: { href: "https://www.eventbrite.com/checkout-external?eid=123", origin: "https://www.eventbrite.com", pathname: "/checkout-external" },
    } as unknown as Window;
    expect(isAllowedSameOriginCheckoutFrame(sameOriginCheckout)).toBe(true);

    const sameOriginAbout = {
      top: topWin,
      location: { href: "https://www.eventbrite.com/about", origin: "https://www.eventbrite.com", pathname: "/about" },
    } as unknown as Window;
    expect(isAllowedSameOriginCheckoutFrame(sameOriginAbout)).toBe(false);

    const paymentChild = {
      top: topWin,
      location: { href: "https://www.eventbrite.com/payment-iframe/stripe", origin: "https://www.eventbrite.com", pathname: "/payment-iframe/stripe" },
    } as unknown as Window;
    expect(isAllowedSameOriginCheckoutFrame(paymentChild)).toBe(false);

    const stripeCdnChild = {
      top: topWin,
      location: { href: "https://b.stripecdn.com/stripethirdparty-srv/assets/v31.6/ApplePay.html", origin: "https://b.stripecdn.com", pathname: "/stripethirdparty-srv/assets/v31.6/ApplePay.html" },
    } as unknown as Window;
    expect(isAllowedSameOriginCheckoutFrame(stripeCdnChild)).toBe(false);

    const crossOriginTop = {
      get location(): Location {
        throw new Error("SecurityError: Blocked a frame with origin");
      },
    };
    const crossOriginChild = {
      top: crossOriginTop,
      location: { href: "https://thirdparty.example/checkout", origin: "https://thirdparty.example", pathname: "/checkout" },
    } as unknown as Window;
    expect(isAllowedSameOriginCheckoutFrame(crossOriginChild)).toBe(false);
  });
});

describe("Fix 5 — Modern Shopify & WooCommerce Cart Totals / Shipping", () => {
  it("extracts Shopify flex-row <div> Subtotal and Estimated total (Bombas / Ridge)", () => {
    const { doc, all } = makeDoc([
      new MiniEl("main", {}, [
        new MiniEl("div", { class: "cart__footer" }, [
          new MiniEl("div", { class: "totals" }, [
            new MiniEl("h2", { class: "totals__subtotal" }, ["Estimated total"]),
            new MiniEl("p", { class: "totals__subtotal-value" }, ["$50.40 USD"]),
          ]),
        ]),
      ]),
    ]);
    const res = extractSummary(all, doc);
    expect(res.totalCents).toBe(5040);
  });

  it("extracts <dl>/<dt>/<dd> cart summary rows", () => {
    const { doc, all } = makeDoc([
      new MiniEl("main", {}, [
        new MiniEl("dl", {}, [
          new MiniEl("dt", {}, ["Subtotal"]),
          new MiniEl("dd", {}, ["$76.00"]),
          new MiniEl("dt", {}, ["Shipping"]),
          new MiniEl("dd", {}, ["$5.00"]),
          new MiniEl("dt", {}, ["Order total"]),
          new MiniEl("dd", {}, ["$81.00"]),
        ]),
      ]),
    ]);
    const res = extractSummary(all, doc);
    expect(res.subtotalCents).toBe(7600);
    expect(res.totalCents).toBe(8100);
    expect(res.lines).toEqual([{ label: "Shipping", amountCents: 500 }]);
  });

  it("extracts WooCommerce tr.woocommerce-shipping-totals.shipping ($6.95 Flat rate)", () => {
    const { doc, all } = makeDoc([
      new MiniEl("main", {}, [
        new MiniEl("table", { class: "shop_table" }, [
          new MiniEl("tbody", {}, [
            new MiniEl("tr", { class: "cart-subtotal" }, [
              new MiniEl("th", {}, ["Subtotal"]),
              new MiniEl("td", {}, ["$9.95"]),
            ]),
            new MiniEl("tr", { class: "woocommerce-shipping-totals shipping" }, [
              new MiniEl("th", {}, ["Shipping"]),
              new MiniEl("td", {}, [
                new MiniEl("ul", { id: "shipping_method" }, [
                  new MiniEl("li", {}, [
                    new MiniEl("input", { type: "hidden", name: "shipping_method[0]", value: "flat_rate:1" }),
                    new MiniEl("label", {}, ["Flat rate: ", new MiniEl("span", { class: "amount" }, ["$6.95"])]),
                  ]),
                ]),
              ]),
            ]),
            new MiniEl("tr", { class: "order-total" }, [
              new MiniEl("th", {}, ["Total"]),
              new MiniEl("td", {}, ["$16.90"]),
            ]),
          ]),
        ]),
      ]),
    ]);
    const res = extractSummary(all, doc);
    expect(res.subtotalCents).toBe(995);
    expect(res.totalCents).toBe(1690);
    expect(res.lines).toEqual([{ label: "Shipping", amountCents: 695 }]);
  });

  it("funnel_state falls back currentTotalCents to subtotalCents when a Shopify cart shows only Subtotal", () => {
    const s = applySnapshot(null, {
      stage: "cart",
      origin: "https://bombas.com",
      path: "/cart",
      fixtureId: null,
      advertisedPriceCents: null,
      advertisedSource: null,
      subtotalCents: 5040,
      totalCents: null,
      lines: [],
      observerOverheadMs: 2.1,
      observedAt: 1000,
      isTopFrame: true,
    });
    expect(s.currentTotalCents).toBe(5040);
  });
});

describe("Fix 6 — Urgency Timer Scope (exclude search/category listing pages)", () => {
  it("excludes search and category listing pages even when JSON-LD is present", () => {
    const { doc } = makeDoc([
      new MiniEl("script", { type: "application/ld+json" }, ['{"@type":"ItemList"}']),
    ]);
    expect(isEligibleForUrgencyVerification(doc, "/d/online/paid--events/")).toBe(false);
    expect(isEligibleForUrgencyVerification(doc, "/search")).toBe(false);
    expect(isEligibleForUrgencyVerification(doc, "/collections/mens-shoes")).toBe(false);
    expect(isEligibleForUrgencyVerification(doc, "/category/electronics")).toBe(false);
    expect(isEligibleForUrgencyVerification(doc, "/cat/books")).toBe(false);
  });

  it("allows product, cart, shipping, review, and explicit data-stage pages", () => {
    const { doc } = makeDoc([
      new MiniEl("script", { type: "application/ld+json" }, ['{"@type":"Offer","price":"99.00"}']),
    ]);
    expect(isEligibleForUrgencyVerification(doc, "/products/mens-dasher")).toBe(true);
    expect(isEligibleForUrgencyVerification(doc, "/collections/mens/products/runner")).toBe(true);
    expect(isEligibleForUrgencyVerification(doc, "/us/en/shoppingcart/")).toBe(true);
    expect(isEligibleForUrgencyVerification(doc, "/cart")).toBe(true);
    expect(isEligibleForUrgencyVerification(doc, "/checkout")).toBe(true);
    expect(isEligibleForUrgencyVerification(doc, "/e/gentell-wound-certification-1062624200589")).toBe(true);

    const { doc: fxDoc } = makeDoc([], { "data-stage": "product" });
    expect(isEligibleForUrgencyVerification(fxDoc, "/fixtures/urgency-fake-22/product")).toBe(true);
  });
});
