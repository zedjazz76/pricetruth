/**
 * PriceTruth content script (isolated world, all_frames).
 * Milestone 1: enforce the payment-iframe early exit and announce liveness locally.
 * No network, no storage of page data, no access to form values.
 */
import { isPaymentFrame, isSensitivePaymentElement, isPaymentIframeElement, shouldExitFrame } from "../shared/payment_boundary";
import { startPriceObserver } from "./price_observer";
import { startConsentAuditor } from "./consent_auditor";
import { startUrgencyVerifier } from "./urgency_verifier";
import { captureSanitizedDomSnapshot } from "./dom_snapshot";

export { isPaymentFrame, isSensitivePaymentElement, isPaymentIframeElement, shouldExitFrame };

const ACTIVE_ATTR = "data-pricetruth-active";

function markActive(): void {
  const apply = (): void => {
    const root = document.documentElement;
    if (root && !root.hasAttribute(ACTIVE_ATTR)) root.setAttribute(ACTIVE_ATTR, "m1");
  };
  if (document.documentElement) apply();
  else document.addEventListener("readystatechange", apply, { once: true });
}

function announce(): void {
  try {
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id) {
      const p = chrome.runtime.sendMessage({
        type: "PT_CONTENT_ACTIVE",
        frameUrl: window.location.origin + window.location.pathname,
        isTopFrame: window.top === window,
      });
      if (p && typeof (p as Promise<unknown>).catch === "function") (p as Promise<unknown>).catch(() => undefined);
    }
  } catch {
    /* extension context unavailable - ignore */
  }
}

export function main(): void {
  // STRICT EARLY EXIT: never execute inside payment-processor or simulated payment iframes.
  let exit = true;
  try {
    exit = shouldExitFrame(window.location.href, { isChildFrame: window.parent !== window, referrer: document.referrer || "" });
  } catch {
    exit = true; // fail closed
  }
  if (exit) {
    return;
  }
  markActive();
  announce();
  // Milestone 2+: multi-step price observer (top frame + same-origin non-payment checkout iframes). Runs strictly after the payment-frame
  // early exit above, and skips every element for which isSensitivePaymentElement / isPaymentIframeElement is true.
  try {
    startPriceObserver();
  } catch {
    /* never interfere with the checkout page */
  }
  try {
    startConsentAuditor();
  } catch {
    /* never interfere with the checkout page */
  }
  try {
    startUrgencyVerifier();
  } catch {
    /* never interfere with the checkout page */
  }
  // Milestone 4: on-demand sanitized DOM snapshot for the local evidence bundle (top frame only,
  // and only reachable after the payment-frame early exit above). Local runtime messaging only.
  try {
    if (window.top === window && typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((msg: { type?: string }, _sender, sendResponse) => {
        if (!msg || msg.type !== "PT_CAPTURE_DOM") return false;
        try {
          sendResponse({ snapshot: captureSanitizedDomSnapshot(document), url: window.location.origin + window.location.pathname });
        } catch {
          sendResponse({ snapshot: "", url: "" });
        }
        return false;
      });
    }
  } catch {
    /* ignore */
  }
  // Milestone 2+ engines (price observer, consent auditor, urgency verifier) attach here,
  // and must skip any element for which isSensitivePaymentElement(el) or isPaymentIframeElement(el) is true.
}

main();
