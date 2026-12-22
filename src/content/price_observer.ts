/**
 * Multi-step price observer (Milestone 2 + Public-Store Hardening).
 *
 * - Captures the advertised price on product/listing pages: schema.org/Offer JSON-LD,
 *   OpenGraph/product meta tags, then semantic DOM selectors.
 * - Extracts order-summary line items (light DOM + open Shadow DOM) on cart/shipping/review steps,
 *   excluding page chrome (header/nav/footer), promotional links, and unselected upsell options.
 * - Detects SPA cart drawers and same-origin non-payment checkout iframes.
 * - Watches for DOM changes with a throttled MutationObserver and measures its own runtime
 *   with performance.now() so per-step overhead stays well under 50 ms.
 * - Sends a structured StageSnapshot to the background service worker (local runtime messaging only).
 *
 * Payment boundary: never attached inside payment frames (caller exits first), and every element
 * that is a sensitive payment input or a payment iframe (or inside one) is skipped; input values
 * are never read.
 */
import type { AdvertisedSource, CheckoutStage, RawLineItem, StageSnapshot } from "../shared/types";
import { isPaymentFrame, isPaymentIframeElement, isSensitivePaymentElement } from "../shared/payment_boundary";
import { classifyLabel, parseMoneyToCents } from "../shared/fee_classifier";

const STAGES: CheckoutStage[] = ["product", "cart", "shipping", "review"];
const THROTTLE_MS = 150;
const MAX_ELEMENTS = 4000;

const CHROME_SELECTOR =
  'header, nav, footer, [role="navigation"], [role="banner"], [role="contentinfo"], [class*="mega-menu" i], [class*="nav-menu" i]';

const CART_DRAWER_SELECTOR =
  '[role="dialog"], [aria-modal="true"], [class*="cart-drawer" i], [id*="cart-drawer" i], [class*="cartdrawer" i], [class*="minicart" i], [class*="mini-cart" i], [class*="drawer-cart" i], cart-drawer, [data-cart-drawer]';

const PROMO_LABEL_RE =
  /\b(under|over|above|starting\s+at|up\s+to|spend\s+more|away\s+from\s+free\s+shipping|to\s+unlock\s+free\s+shipping)\s*$/i;

const PROMO_FULL_RE =
  /\b(gifts?|ebooks?|books?|shop|items?|deals?|styles?|products?|toys?|gear|clothes?|sale|save|offers?|free\s+shipping)\s+(on\s+orders?\s+)?(under|over|above|starting\s+at|up\s+to|when\s+you\s+spend)\b/i;

const SUMMARY_LABEL_RE =
  /^\s*(subtotal|estimated\s+subtotal|bag\s+subtotal|cart\s+subtotal|shipping|estimated\s+shipping|standard\s+shipping|delivery|tax|estimated\s+tax|sales\s+tax|vat|estimated\s+total|order\s+total|grand\s+total|total)\b/i;

const LISTING_PATH_RE =
  /^\/(d|search|collections?|categor(?:y|ies)|cat|browse|discover|directory|results)(\/|$)/i;

const SAME_ORIGIN_CHECKOUT_FRAME_RE =
  /\/(checkout|cart|shopping[-_]?cart|order|ticket|summary|bag|basket|billing)/i;

export interface ObserverStats {
  runs: number;
  samplesMs: number[];
  lastSnapshot: StageSnapshot | null;
}

const stats: ObserverStats = { runs: 0, samplesMs: [], lastSnapshot: null };

function isSkipped(el: Element): boolean {
  try {
    if (isSensitivePaymentElement(el)) return true;
    if (isPaymentIframeElement(el)) return true;
    const tag = el.tagName;
    if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") return true;
  } catch {
    return true;
  }
  return false;
}

/** True if an element lives inside site navigation/header/footer chrome (excluding cart drawers mounted in header). */
export function isNavOrChrome(el: Element): boolean {
  try {
    if (typeof el.closest !== "function") return false;
    const chromeAnc = el.closest(CHROME_SELECTOR);
    if (!chromeAnc) return false;
    const drawer = el.closest(CART_DRAWER_SELECTOR);
    if (drawer && chromeAnc.contains(drawer)) return false;
    return true;
  } catch {
    return false;
  }
}

/** True if an element represents an unselected radio/checkbox/option upsell control. */
export function isUnselectedOptionRow(el: Element): boolean {
  try {
    if (el.tagName === "OPTION") {
      return !(el as HTMLOptionElement).selected;
    }
    if (el.tagName === "SELECT" || (typeof el.closest === "function" && el.closest("select"))) {
      return true;
    }
    if (el.getAttribute("aria-checked") === "false" || el.getAttribute("aria-selected") === "false") {
      return true;
    }
    const inputs = Array.from(el.querySelectorAll('input[type="radio"], input[type="checkbox"]')) as HTMLInputElement[];
    if (inputs.length > 0 && inputs.every((inp) => !inp.checked)) {
      return true;
    }
    if (el.tagName === "LABEL") {
      const forId = el.getAttribute("for");
      if (forId && el.ownerDocument) {
        const target = el.ownerDocument.getElementById(forId) as HTMLInputElement | null;
        if (target && (target.type === "radio" || target.type === "checkbox") && !target.checked) {
          return true;
        }
      }
    }
  } catch {
    /* ignore */
  }
  return false;
}

/** Collect elements from the light DOM and any open shadow roots, skipping payment elements/iframes. */
export function collectElements(root: Document | ShadowRoot | Element = document): Element[] {
  const out: Element[] = [];
  const visit = (node: Element): void => {
    if (out.length >= MAX_ELEMENTS) return;
    if (isSkipped(node)) return;
    out.push(node);
    if (node.shadowRoot) {
      for (const c of Array.from(node.shadowRoot.children)) visit(c);
    }
    for (const c of Array.from(node.children)) visit(c);
  };
  const children =
    typeof Document !== "undefined" && root instanceof Document
      ? root.documentElement
        ? [root.documentElement]
        : []
      : Array.from(root.children);
  for (const c of children) visit(c);
  return out;
}

function textOf(el: Element): string {
  // textContent never exposes <input> values; still, skip sensitive descendants and <select> dropdowns defensively.
  let t = "";
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) t += n.nodeValue ?? "";
    else if (n.nodeType === 1) {
      const e = n as Element;
      if (isSkipped(e) || e.tagName === "SELECT" || e.tagName === "OPTION" || e.tagName === "DEL" || e.tagName === "S") continue;
      t += " " + textOf(e) + " ";
      if (e.shadowRoot) for (const c of Array.from(e.shadowRoot.children)) t += " " + textOf(c) + " ";
    }
  }
  if (el.shadowRoot && el.childNodes.length === 0) {
    for (const c of Array.from(el.shadowRoot.children)) t += " " + textOf(c) + " ";
  }
  return t.replace(/\s+/g, " ").trim();
}

function isElementVisible(el: Element): boolean {
  try {
    if (el.hasAttribute("hidden")) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    const htmlEl = el as HTMLElement;
    if (htmlEl.style && (htmlEl.style.display === "none" || htmlEl.style.visibility === "hidden")) return false;
    const win = el.ownerDocument?.defaultView;
    if (win && typeof win.getComputedStyle === "function") {
      const cs = win.getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    }
    const isJsdom = typeof navigator !== "undefined" && /jsdom|happy-dom/i.test(navigator.userAgent || "");
    if (!isJsdom && typeof el.getBoundingClientRect === "function") {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 && rect.height <= 0) return false;
    }
  } catch {
    /* ignore */
  }
  return true;
}

const MONEY_RE = /(?:[-\u2212]?\s*[$\u20ac\u00a3\u00a5]\s*\d[\d.,\s]*|\b\d+[.,]\d{2}\b|^\s*free\s*$)/i;

/** Detect an open SPA cart drawer/dialog containing subtotal/total and/or checkout CTA. */
export function findOpenCartDrawer(
  doc: Document = document,
  search: string = typeof location !== "undefined" ? location.search : "",
): Element | null {
  try {
    const querySignalsCartDrawer = /[?&](openCartDrawer|cart_drawer|showCart)=(true|1)/i.test(search || "");
    const candidates = Array.from(doc.querySelectorAll(CART_DRAWER_SELECTOR));
    for (const el of candidates) {
      if (isSkipped(el) || !isElementVisible(el)) continue;
      const txt = textOf(el);
      if (!txt || txt.length < 4) continue;
      const hasCartWords =
        /(subtotal|estimated\s+total|order\s+total|your\s+cart|your\s+bag|shopping\s+cart|shopping\s+bag|cart\s*\(\d+\)|bag\s*\(\d+\))/i.test(
          txt,
        );
      const hasCheckoutCta = /(checkout|check\s+out|proceed\s+to|view\s+cart|go\s+to\s+cart)/i.test(txt);
      const hasMoney = MONEY_RE.test(txt);
      if ((hasCartWords && (hasCheckoutCta || hasMoney)) || (querySignalsCartDrawer && (hasCartWords || hasCheckoutCta || hasMoney))) {
        return el;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * True if this window is allowed to run the price observer:
 * - Always allowed in the top frame (after payment-frame early exit).
 * - Allowed in a same-origin, non-payment child iframe whose URL path looks like a checkout/cart/order-summary frame.
 * - Cross-origin iframes and all payment iframes are strictly excluded.
 */
export function isAllowedSameOriginCheckoutFrame(win: Window = window): boolean {
  try {
    if (win.top === win) return true;
    if (isPaymentFrame(win.location.href)) return false;
    let sameOrigin = false;
    try {
      sameOrigin = Boolean(
        win.location.origin &&
          win.location.origin !== "null" &&
          win.top &&
          win.top.location.origin === win.location.origin,
      );
    } catch {
      return false; // cross-origin SecurityError -> strictly excluded
    }
    if (!sameOrigin) return false;
    return SAME_ORIGIN_CHECKOUT_FRAME_RE.test(win.location.pathname || "");
  } catch {
    return false;
  }
}

export function detectStage(
  doc: Document = document,
  path: string = typeof location !== "undefined" ? location.pathname : "",
  search: string = typeof location !== "undefined" ? location.search : "",
): CheckoutStage | null {
  const attr = (doc.documentElement?.getAttribute("data-stage") || doc.body?.getAttribute("data-stage") || "").toLowerCase();
  if ((STAGES as string[]).includes(attr)) return attr as CheckoutStage;

  // Open SPA cart drawer takes precedence over underlying product/home URL
  if (findOpenCartDrawer(doc, search)) return "cart";

  const p = (path || "").toLowerCase();
  const seg = p.split("/").filter(Boolean).pop() ?? "";

  if (/^(shipping|delivery)$/.test(seg)) return "shipping";
  if (/^(review|payment|checkout|confirm|order-review|checkout-external)$/.test(seg)) return "review";
  if (/^(shopping[-_]?cart|cart|bag|basket|shopping[-_]?bag)$/.test(seg)) return "cart";
  if (/^(product|products|item|listing|dp|p)$/.test(seg)) return "product";

  if (/\/(shopping[-_]?cart|cart|bag|basket|shopping[-_]?bag)(\/|$)/.test(p)) return "cart";
  if (/\/(checkout|checkout-external|order-review|order-summary)(\/|$)/.test(p)) return "review";
  if (/\/(product|products|item|listing|dp|p)\//.test(p)) return "product";

  // Semantic fallback: avoid mistaking search/category listing pages for product pages.
  if (
    !LISTING_PATH_RE.test(p) &&
    doc.querySelector('script[type="application/ld+json"]') &&
    !doc.querySelector(".summary, [data-order-summary], #order-summary")
  ) {
    return "product";
  }
  if (doc.querySelector(".summary, [data-order-summary], #order-summary, [data-testid='order-total']")) return "review";
  return null;
}

function priceFromJsonLd(doc: Document): number | null {
  const scripts = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'));
  const findOffer = (node: unknown, depth = 0): number | null => {
    if (!node || depth > 6) return null;
    if (Array.isArray(node)) {
      for (const n of node) {
        const v = findOffer(n, depth + 1);
        if (v !== null) return v;
      }
      return null;
    }
    if (typeof node !== "object") return null;
    const o = node as Record<string, unknown>;
    const type = o["@type"];
    const types = Array.isArray(type) ? type.map(String) : [String(type ?? "")];
    if (types.some((t) => /^(Offer|AggregateOffer)$/i.test(t))) {
      for (const k of ["price", "lowPrice", "minPrice"]) {
        const raw = o[k];
        if (raw !== undefined && raw !== null) {
          const c = typeof raw === "number" ? Math.round(raw * 100) : parseMoneyToCents(String(raw));
          if (c !== null && c > 0) return c;
        }
      }
      const spec = o["priceSpecification"];
      if (spec) {
        const v = findOffer(
          Array.isArray(spec)
            ? spec.map((s) => ({ ...(s as object), "@type": "Offer" }))
            : { ...(spec as object), "@type": "Offer" },
          depth + 1,
        );
        if (v !== null) return v;
      }
    }
    for (const k of ["@graph", "offers", "hasVariant", "itemListElement", "mainEntity"]) {
      if (o[k] !== undefined) {
        const v = findOffer(o[k], depth + 1);
        if (v !== null) return v;
      }
    }
    return null;
  };
  for (const s of scripts) {
    try {
      const json = JSON.parse(s.textContent || "null") as unknown;
      const v = findOffer(json);
      if (v !== null) return v;
    } catch {
      /* malformed JSON-LD - ignore */
    }
  }
  return null;
}

function priceFromMeta(doc: Document): number | null {
  for (const sel of [
    'meta[property="product:price:amount"]',
    'meta[property="og:price:amount"]',
    'meta[name="twitter:data1"]',
    'meta[itemprop="price"]',
  ]) {
    const m = doc.querySelector(sel);
    const c = m ? parseMoneyToCents(m.getAttribute("content")) : null;
    if (c !== null && c > 0) return c;
  }
  return null;
}

const DOM_PRICE_SELECTORS = [
  '[itemprop="price"]',
  "[data-price]",
  "[data-product-price]",
  '[data-testid="advertised-price"]',
  ".product-price",
  ".price--main",
  ".price",
  "#price",
  ".a-price .a-offscreen",
];

function priceFromDom(elements: Element[]): number | null {
  for (const sel of DOM_PRICE_SELECTORS) {
    for (const el of elements) {
      if (isNavOrChrome(el)) continue;
      let hit = false;
      try {
        hit = el.matches(sel);
      } catch {
        hit = false;
      }
      if (!hit) continue;
      // Skip prices inside an order summary (those are checkout totals, not advertised prices).
      if (el.closest(".summary, [data-order-summary]")) continue;
      const content = el.getAttribute("content") || el.getAttribute("data-price") || el.getAttribute("data-product-price");
      let c = content ? parseMoneyToCents(content) : null;
      if (c === null) c = parseMoneyToCents(textOf(el));
      if (c !== null && c > 0) return c;
    }
  }
  return null;
}

export function captureAdvertisedPrice(doc: Document, elements: Element[]): { cents: number | null; source: AdvertisedSource | null } {
  const j = priceFromJsonLd(doc);
  if (j !== null) return { cents: j, source: "jsonld" };
  const m = priceFromMeta(doc);
  if (m !== null) return { cents: m, source: "meta" };
  const d = priceFromDom(elements);
  if (d !== null) return { cents: d, source: "dom" };
  return { cents: null, source: null };
}

function amountOf(el: Element): number | null {
  const content = el.getAttribute("content") || el.getAttribute("data-amount") || el.getAttribute("data-price-cents");
  if (el.hasAttribute("data-price-cents")) {
    const n = Number(el.getAttribute("data-price-cents"));
    if (Number.isFinite(n)) return Math.round(n);
  }
  if (content && /\d/.test(content)) {
    const c = parseMoneyToCents(content);
    if (c !== null) return c;
  }
  const t = textOf(el);
  if (!MONEY_RE.test(t)) return null;
  return parseMoneyToCents(t);
}

const LABEL_HINT = /(label|name|title|desc)/i;
const AMOUNT_HINT = /(amt|amount|price|value|cost|total)/i;

function isMeaningfulCell(el: Element): boolean {
  if (isSkipped(el)) return false;
  if (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "OPTION") return false;
  return textOf(el).length > 0 || el.hasAttribute("data-price-cents") || el.hasAttribute("data-amount");
}

function splitLabelAmount(row: Element): { label: string; amountCents: number } | null {
  const kids = Array.from(row.children).filter(isMeaningfulCell);
  const shadowKids = row.shadowRoot ? Array.from(row.shadowRoot.children).filter(isMeaningfulCell) : [];
  const cells = [...kids, ...shadowKids];
  if (cells.length < 2) {
    // Single-container rows like "Service Fee .... $4.00"
    const t = textOf(row);
    const m = /^(.*?)\s*((?:[-\u2212]\s*)?[$\u20ac\u00a3]\s*\d[\d.,]*|free)\s*$/i.exec(t);
    if (!m) return null;
    const amount = parseMoneyToCents(m[2]);
    const label = (m[1] || "").replace(/[:\-\u2013\u2014]+$/, "").trim();
    return label && amount !== null ? { label, amountCents: amount } : null;
  }
  let amountEl: Element | null = null;
  for (let i = cells.length - 1; i >= 0; i--) {
    const c = cells[i]!;
    const cls = (c.getAttribute("class") || "") + " " + (c.getAttribute("data-testid") || "");
    if (AMOUNT_HINT.test(cls) && amountOf(c) !== null) {
      amountEl = c;
      break;
    }
  }
  if (!amountEl) {
    for (let i = cells.length - 1; i >= 0; i--) {
      if (amountOf(cells[i]!) !== null) {
        amountEl = cells[i]!;
        break;
      }
    }
  }
  if (!amountEl) return null;
  const amount = amountOf(amountEl);
  if (amount === null) return null;
  let labelEl: Element | null = null;
  for (const c of cells) {
    if (c === amountEl) continue;
    const cls = (c.getAttribute("class") || "") + " " + (c.getAttribute("data-testid") || "");
    if (LABEL_HINT.test(cls) && textOf(c)) {
      labelEl = c;
      break;
    }
  }
  if (!labelEl) labelEl = cells.find((c) => c !== amountEl && textOf(c).length > 0) ?? null;
  const label = labelEl ? textOf(labelEl).replace(/[:\-\u2013\u2014]+$/, "").trim() : "";
  if (!label || label.length > 120) return null;
  return { label, amountCents: amount };
}

function isPromoRow(el: Element, label: string): boolean {
  if (PROMO_LABEL_RE.test(label)) return true;
  const full = textOf(el);
  if (PROMO_FULL_RE.test(full)) return true;
  if (el.tagName === "A") return true;
  return false;
}

const ROW_SELECTOR = "tr, li, dl > div, .line-item, .summary-line, .summary-row, [data-line-item], [data-line-kind], dt";

function isFlexSummaryRow(el: Element): boolean {
  const tag = el.tagName;
  if (tag !== "DIV" && tag !== "P" && tag !== "SECTION") return false;
  if (el.querySelector("tr, li, table, dl")) return false;
  const kids = Array.from(el.children).filter(isMeaningfulCell);
  if (kids.length < 2 || kids.length > 4) return false;
  const txt = textOf(el);
  if (!txt || txt.length > 140) return false;
  // Require at least one child to start with a known summary label (Subtotal, Shipping, Estimated total, Total, Tax, etc.)
  return kids.some((k) => SUMMARY_LABEL_RE.test(textOf(k)));
}

export interface SummaryExtraction {
  lines: RawLineItem[];
  subtotalCents: number | null;
  totalCents: number | null;
}

function extractSummaryFromPool(elements: Element[]): SummaryExtraction {
  const lines: RawLineItem[] = [];
  let subtotalCents: number | null = null;
  let totalCents: number | null = null;
  const seenRows = new Set<Element>();

  for (const el of elements) {
    if (seenRows.has(el)) continue;
    if (isNavOrChrome(el)) continue;
    if (isUnselectedOptionRow(el)) continue;

    // WooCommerce shipping row: <tr class="woocommerce-shipping-totals shipping"><th>Shipping</th><td><ul><li>...</li></ul></td></tr>
    if (
      el.tagName === "TR" &&
      (el.classList.contains("shipping") || el.classList.contains("woocommerce-shipping-totals"))
    ) {
      const td = el.querySelector("td");
      if (td) {
        const lis = Array.from(td.querySelectorAll("li"));
        let selectedLi: Element | null = null;
        for (const li of lis) {
          const checked = li.querySelector('input[type="radio"]:checked, input[type="checkbox"]:checked');
          if (checked) {
            selectedLi = li;
            break;
          }
        }
        if (!selectedLi) {
          selectedLi = lis.find((li) => Boolean(li.querySelector('input[type="hidden"]')) && amountOf(li) !== null) ?? null;
        }
        if (!selectedLi && lis.length === 1 && amountOf(lis[0]!) !== null) {
          selectedLi = lis[0]!;
        }
        const target = selectedLi ?? td;
        const amt = amountOf(target);
        if (amt !== null) {
          const thText = el.querySelector("th") ? textOf(el.querySelector("th")!) : "";
          const label = thText && /shipping|delivery/i.test(thText) ? thText : "Shipping";
          lines.push({ label, amountCents: amt });
          seenRows.add(el);
          for (const li of lis) seenRows.add(li);
          continue;
        }
      }
    }

    let isRow = false;
    try {
      isRow = el.matches(ROW_SELECTOR);
    } catch {
      isRow = false;
    }
    if (!isRow) {
      isRow = isFlexSummaryRow(el);
    }
    if (!isRow) continue;

    // Skip nested rows (a li containing a table etc.) - prefer the innermost row.
    if (el.querySelector("tr, li")) continue;

    let pair: { label: string; amountCents: number } | null;
    if (el.tagName === "DT") {
      const dd = el.nextElementSibling;
      if (!dd || dd.tagName !== "DD") continue;
      const label = textOf(el).replace(/[:\-\u2013\u2014]+$/, "").trim();
      const amount = amountOf(dd);
      pair = label && amount !== null ? { label, amountCents: amount } : null;
    } else {
      pair = splitLabelAmount(el);
    }
    if (!pair) continue;
    if (isPromoRow(el, pair.label)) continue;

    seenRows.add(el);
    const cat = classifyLabel(pair.label);
    if (cat === "total" || el.classList.contains("total") || el.querySelector('[data-testid="order-total"]')) {
      if (cat === "total" || /^\s*(order |grand |estimated )?total/i.test(pair.label)) {
        totalCents = pair.amountCents;
        continue;
      }
    }
    if (cat === "subtotal") {
      subtotalCents = pair.amountCents;
      continue;
    }
    lines.push({ label: pair.label, amountCents: pair.amountCents });
  }

  if (totalCents === null) {
    const t = elements.find(
      (e) => !isNavOrChrome(e) && (e.getAttribute("data-testid") === "order-total" || e.matches("[data-order-total]")),
    );
    if (t) totalCents = amountOf(t);
  }
  return { lines, subtotalCents, totalCents };
}

export function extractSummary(elements: Element[], doc?: Document): SummaryExtraction {
  const nonChrome = elements.filter((el) => !isNavOrChrome(el));
  // Prefer scoping to <main> when present and non-empty so page sidebars/chrome don't pollute cart totals.
  if (doc) {
    const mainEl = doc.querySelector("main, [role='main']");
    if (mainEl) {
      const mainPool = nonChrome.filter((el) => mainEl.contains(el));
      if (mainPool.length > 0) {
        const res = extractSummaryFromPool(mainPool);
        if (res.totalCents !== null || res.subtotalCents !== null || res.lines.length > 0) {
          return res;
        }
      }
    }
  }
  return extractSummaryFromPool(nonChrome);
}

function fixtureIdOf(doc: Document, path: string): string | null {
  const a = doc.documentElement?.getAttribute("data-fixture");
  if (a) return a;
  const m = /^\/fixtures\/([a-z0-9-]+)/i.exec(path);
  return m ? m[1]! : null;
}

/** Build a snapshot for the current page. Returns the snapshot and records timing. */
export function captureSnapshot(isTopFrame: boolean): StageSnapshot | null {
  const t0 = performance.now();
  const stage = detectStage(document, location.pathname, location.search);
  if (!stage) return null;
  const path = location.pathname;
  const elements = collectElements(document);
  let advertisedPriceCents: number | null = null;
  let advertisedSource: AdvertisedSource | null = null;
  let lines: RawLineItem[] = [];
  let subtotalCents: number | null = null;
  let totalCents: number | null = null;
  if (stage === "product") {
    const a = captureAdvertisedPrice(document, elements);
    advertisedPriceCents = a.cents;
    advertisedSource = a.source;
  } else {
    const drawer = stage === "cart" ? findOpenCartDrawer(document, location.search) : null;
    let s: SummaryExtraction | null = null;
    if (drawer) {
      const drawerRes = extractSummary(collectElements(drawer));
      if (drawerRes.totalCents !== null || drawerRes.subtotalCents !== null || drawerRes.lines.length > 0) {
        s = drawerRes;
      }
    }
    if (!s) {
      s = extractSummary(elements, document);
    }
    lines = s.lines;
    subtotalCents = s.subtotalCents;
    totalCents = s.totalCents;
  }
  const t1 = performance.now();
  const snap: StageSnapshot = {
    stage,
    origin: location.origin,
    path,
    fixtureId: fixtureIdOf(document, path),
    advertisedPriceCents,
    advertisedSource,
    subtotalCents,
    totalCents,
    lines,
    observerOverheadMs: Math.round((t1 - t0) * 1000) / 1000,
    observedAt: Date.now(),
    isTopFrame,
  };
  stats.runs++;
  stats.samplesMs.push(snap.observerOverheadMs);
  stats.lastSnapshot = snap;
  return snap;
}

function signature(s: StageSnapshot): string {
  return JSON.stringify([s.stage, s.path, s.advertisedPriceCents, s.subtotalCents, s.totalCents, s.lines]);
}

function send(snapshot: StageSnapshot): void {
  try {
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id) {
      const p = chrome.runtime.sendMessage({ type: "PT_STAGE_SNAPSHOT", snapshot });
      if (p && typeof (p as Promise<unknown>).catch === "function") (p as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    /* extension context invalidated - ignore */
  }
}

/** Attach the observer. Must only be called after the payment-frame early exit. */
export function startPriceObserver(): void {
  const isTopFrame = window.top === window;
  if (!isTopFrame && !isAllowedSameOriginCheckoutFrame(window)) return;
  let lastSig = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastRun = 0;
  let shadowRescan: (() => void) | null = null;

  const run = (): void => {
    timer = null;
    lastRun = performance.now();
    try {
      shadowRescan?.();
    } catch {
      /* ignore */
    }
    try {
      const snap = captureSnapshot(isTopFrame);
      if (!snap) return;
      const sig = signature(snap);
      if (sig === lastSig) return;
      lastSig = sig;
      send(snap);
    } catch {
      /* never break the checkout page */
    }
  };

  const schedule = (): void => {
    if (timer !== null) return;
    const wait = Math.max(0, THROTTLE_MS - (performance.now() - lastRun));
    timer = setTimeout(run, wait);
  };

  run();
  // Late-rendered content (client-side rendering) shortly after idle.
  setTimeout(schedule, 300);

  try {
    const mo = new MutationObserver((records) => {
      // Ignore mutations caused solely inside payment elements / iframes.
      for (const r of records) {
        const t = r.target.nodeType === 1 ? (r.target as Element) : r.target.parentElement;
        if (t && (isSensitivePaymentElement(t) || (t.tagName === "IFRAME" && isPaymentIframeElement(t)))) continue;
        schedule();
        return;
      }
    });
    const opts: MutationObserverInit = { childList: true, subtree: true, characterData: true };
    mo.observe(document.documentElement, opts);
    // Mutations inside open shadow roots do not propagate to the document observer, so observe each
    // open shadow root too (payment elements / payment iframes are skipped).
    const observedShadows = new WeakSet<ShadowRoot>();
    const observeShadows = (): void => {
      for (const el of collectElements(document)) {
        const sr = el.shadowRoot;
        if (sr && !observedShadows.has(sr)) {
          observedShadows.add(sr);
          try {
            mo.observe(sr, opts);
          } catch {
            /* ignore */
          }
        }
      }
    };
    observeShadows();
    shadowRescan = observeShadows;
  } catch {
    /* MutationObserver unavailable */
  }

  // Expose read-only stats for local debugging / benchmarks (isolated world only; not visible to the page).
  try {
    (globalThis as unknown as { __priceTruthObserver?: ObserverStats }).__priceTruthObserver = stats;
  } catch {
    /* ignore */
  }
}
