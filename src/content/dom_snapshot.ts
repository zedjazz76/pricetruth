/**
 * PriceTruth Milestone 4: sanitized DOM snapshot for the local Evidence Bundle.
 *
 * Read-only clone of the top-frame document with:
 *   - scripts, styles, noscript, templates, svg, canvas removed
 *   - every <iframe> removed (payment-processor iframes are never read)
 *   - every <input>, <select>, <textarea> removed, EXCEPT checkbox/radio consent state
 *     (checked attribute only) - input VALUES are never read
 *   - inline event handlers removed, query strings/fragments stripped from URL attributes
 * The snapshot is scrubbed again by the PII scrubber before it is exported.
 */
import { isPaymentIframeElement, isSensitivePaymentElement } from "../shared/payment_boundary";

const MAX_SNAPSHOT_CHARS = 400_000;

function stripUrlAttributes(el: Element): void {
  for (const a of ["href", "src", "action", "formaction", "srcset", "poster"]) {
    const v = el.getAttribute(a);
    if (v !== null) el.setAttribute(a, v.split(/[?#]/)[0] ?? "");
  }
  for (const attr of Array.from(el.attributes)) {
    if (/^on/i.test(attr.name)) el.removeAttribute(attr.name);
    if (/^(value|data-token|data-session)$/i.test(attr.name) && (el.tagName || "").toLowerCase() !== "option") el.removeAttribute(attr.name);
  }
}

export function captureSanitizedDomSnapshot(doc: Document = document): string {
  const root = doc.documentElement;
  if (!root) return "";
  const clone = root.cloneNode(true) as Element;
  for (const el of Array.from(clone.querySelectorAll("script, style, noscript, template, svg, canvas, link, meta, object, embed"))) el.remove();
  for (const el of Array.from(clone.querySelectorAll("iframe, frame"))) {
    const marker = doc.createComment(isPaymentIframeElement(el) ? " payment iframe removed " : " iframe removed ");
    el.replaceWith(marker);
  }
  for (const el of Array.from(clone.querySelectorAll("input, select, textarea"))) {
    const tag = (el.tagName || "").toLowerCase();
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (tag === "input" && (type === "checkbox" || type === "radio") && !isSensitivePaymentElement(el)) {
      const kept = doc.createElement("input");
      kept.setAttribute("type", type);
      if (el.hasAttribute("checked")) kept.setAttribute("checked", "");
      const label = el.getAttribute("aria-label") || el.getAttribute("name");
      if (label) kept.setAttribute("aria-label", label);
      el.replaceWith(kept);
      continue;
    }
    el.replaceWith(doc.createComment(isSensitivePaymentElement(el) ? " payment field removed " : " form field removed "));
  }
  for (const el of [clone, ...Array.from(clone.querySelectorAll("*"))]) stripUrlAttributes(el);
  const html = "<!doctype html>\n<html" + Array.from(clone.attributes).map((a) => " " + a.name + '="' + a.value.replace(/"/g, "&quot;") + '"').join("") + ">" + clone.innerHTML + "</html>";
  return html.length > MAX_SNAPSHOT_CHARS ? html.slice(0, MAX_SNAPSHOT_CHARS) + "\n<!-- truncated -->" : html;
}
