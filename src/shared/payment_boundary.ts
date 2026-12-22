/**
 * Payment boundary guardrails (PoC plan §4 "Strict Security & Privacy Boundary").
 * Pure functions over rules/payment_denylist.json. No DOM writes, no network.
 */
import denylist from "../../rules/payment_denylist.json";

export interface PaymentDenylist {
  version: number;
  paymentFrameHosts: string[];
  simulatedLocalPaymentFrameHosts: string[];
  simulatedLocalPaymentFramePathPrefixes: string[];
  sensitiveInputs: {
    inputTypes: string[];
    autocompletePrefixes: string[];
    autocompleteTokens: string[];
    attributePattern: string;
    attributes: string[];
    containerSelectors: string[];
  };
}

export const PAYMENT_DENYLIST: PaymentDenylist = denylist as PaymentDenylist;

function hostMatches(host: string, entry: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  const e = entry.toLowerCase();
  return h === e || h.endsWith("." + e);
}

function safeParse(url: string, base?: string): URL | null {
  try {
    return base ? new URL(url, base) : new URL(url);
  } catch {
    return null;
  }
}

/**
 * True if the given frame URL belongs to a payment processor (or a simulated local
 * payment iframe used by the fixture harness). Such frames must never be inspected.
 */
export function isPaymentFrame(url: string): boolean {
  if (!url) return false;
  const u = safeParse(url, "http://localhost/");
  if (!u) return false;
  const host = u.hostname.toLowerCase();
  for (const entry of PAYMENT_DENYLIST.paymentFrameHosts) {
    if (hostMatches(host, entry)) return true;
  }
  for (const entry of PAYMENT_DENYLIST.simulatedLocalPaymentFrameHosts) {
    if (hostMatches(host, entry)) return true;
  }
  const path = u.pathname.toLowerCase();
  for (const prefix of PAYMENT_DENYLIST.simulatedLocalPaymentFramePathPrefixes) {
    const p = prefix.toLowerCase();
    if (path === p.replace(/\/$/, "") || path.startsWith(p)) return true;
  }
  return false;
}

const ATTR_RE = new RegExp(PAYMENT_DENYLIST.sensitiveInputs.attributePattern, "i");

function attr(el: Element, name: string): string | null {
  return typeof el.getAttribute === "function" ? el.getAttribute(name) : null;
}

/**
 * True if an element is (or is inside) a sensitive payment input: type=password,
 * autocomplete cc-*, or name/id/aria-label/placeholder/data-testid matching
 * card|cvv|cvc|csc|pan|iban|routing|ssn|exp, or inside a known payment container.
 * Reads only element metadata attributes - never the field value.
 */
export function isSensitivePaymentElement(el: Element | null | undefined): boolean {
  if (!el || typeof el.getAttribute !== "function") return false;
  const s = PAYMENT_DENYLIST.sensitiveInputs;
  const tag = (el.tagName || "").toLowerCase();

  if (tag === "input" || tag === "select" || tag === "textarea") {
    const type = (attr(el, "type") || "").toLowerCase();
    if (s.inputTypes.includes(type)) return true;

    const ac = (attr(el, "autocomplete") || "").toLowerCase();
    if (ac) {
      const tokens = ac.split(/\s+/);
      for (const t of tokens) {
        if (s.autocompletePrefixes.some((p) => t.startsWith(p))) return true;
        if (s.autocompleteTokens.includes(t)) return true;
      }
    }
    for (const a of s.attributes) {
      const v = attr(el, a);
      if (v && ATTR_RE.test(v)) return true;
    }
  }

  if (typeof el.closest === "function") {
    for (const sel of s.containerSelectors) {
      try {
        if (el.closest(sel)) return true;
      } catch {
        /* invalid selector - ignore */
      }
    }
  }
  return false;
}

/** True if an <iframe> element embeds a payment frame (by src) or is marked as a payment element. */
export function isPaymentIframeElement(el: Element): boolean {
  if ((el.tagName || "").toLowerCase() !== "iframe") return false;
  const src = attr(el, "src");
  if (src && isPaymentFrame(src)) return true;
  for (const sel of PAYMENT_DENYLIST.sensitiveInputs.containerSelectors) {
    try {
      if (el.matches(sel)) return true;
    } catch {
      /* ignore */
    }
  }
  const title = (attr(el, "title") || "") + " " + (attr(el, "name") || "") + " " + (attr(el, "id") || "");
  return /payment|stripe|paypal|braintree|adyen|card/i.test(title);
}


/** Early-exit decision for the frame a content script was injected into. */
export function shouldExitFrame(url: string, frame?: { isChildFrame: boolean; referrer: string }): boolean {
  if (isPaymentFrame(url)) return true;
  // about:blank / srcdoc children of a payment frame inherit the parent's boundary.
  try {
    if ((url === "about:blank" || url.startsWith("about:srcdoc")) && frame !== undefined && frame.isChildFrame) {
      const parentUrl = frame?.referrer ?? "";
      if (parentUrl && isPaymentFrame(parentUrl)) return true;
    }
  } catch {
    return true; // cannot determine -> fail closed
  }
  return false;
}

