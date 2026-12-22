/**
 * PriceTruth Milestone 4: 1-click FTC / State AG / chargeback Evidence Bundle exporter.
 *
 * Produces a timestamped, self-contained JSON manifest and a self-contained HTML report
 * (inline CSS only; 0 external CSS/JS/fonts/images). Every string is passed through the
 * deterministic PII scrubber, and a SHA-256 integrity hash is computed locally with Web Crypto
 * over the canonical JSON payload and embedded in both outputs.
 */
import type { CheckoutSession, CheckoutStage, FeeCategory } from "../shared/types";
import { discoverBuyerNamesInObject, domainOnly, escapeXml, scrubPiiObject, scrubPiiText, type ScrubOptions } from "../shared/pii_scrubber";

export const EVIDENCE_SCHEMA = "pricetruth-evidence-bundle/v1";
export const ZERO_EGRESS_ATTESTATION =
  "Generated 100% locally by the PriceTruth browser extension. Extension pages enforce connect-src 'none'; no data was transmitted to any server.";

export interface EvidenceInput {
  session: CheckoutSession;
  /** Raw DOM snapshot of the checkout page (will be sanitized + scrubbed). */
  domSnapshot?: string | null;
  extensionVersion: string;
  now?: Date;
  knownBuyerNames?: readonly string[];
  timeZone?: string;
}

export interface EvidenceLineItem {
  label: string;
  amountCents: number;
  category: FeeCategory;
  firstSeenStage: CheckoutStage;
}

export interface EvidenceStep {
  stage: CheckoutStage;
  url: string;
  observedAtIso: string;
  advertisedPriceCents: number | null;
  subtotalCents: number | null;
  totalCents: number | null;
  lineItems: EvidenceLineItem[];
}

export interface EvidencePayload {
  schema: typeof EVIDENCE_SCHEMA;
  metadata: {
    generatedAtUtc: string;
    generatedAtLocal: string;
    localTimeZone: string;
    merchantDomain: string;
    extensionVersion: string;
    sessionId: string;
    checkoutStage: CheckoutStage;
    zeroEgressAttestation: string;
    piiScrubbed: true;
    paymentFieldsExcluded: true;
  };
  priceProgression: EvidenceStep[];
  feeClassification: {
    advertisedPriceCents: number | null;
    currentTotalCents: number | null;
    legitimateTaxCents: number;
    shippingCents: number;
    junkFeesCents: number;
    dripFeeRatioPct: number;
    lineItems: EvidenceLineItem[];
  };
  trapFindings: {
    kind: string;
    stage: CheckoutStage;
    summary: string;
    confidence: number;
    amountCents?: number;
    timerVerdict?: string;
    evidence?: Record<string, string | number | boolean | null>;
  }[];
  timerVerdict: string | null;
  domSnapshot: string;
}

export interface EvidenceBundle extends EvidencePayload {
  integrity: {
    algorithm: "SHA-256";
    canonicalization: "sorted-keys compact JSON (UTF-8)";
    sha256: string;
  };
}

// ------------------------------------------------------------------ sanitizing

const SENSITIVE_ATTR_RE = /card|cvv|cvc|csc|\bpan\b|iban|routing|ssn|exp/i;

/**
 * Sanitize a DOM snapshot string: drop scripts/styles/noscript/templates, drop iframes (payment
 * frames included), drop every form control that could hold payment or personal input values
 * (input/select/textarea), drop inline event handlers, and strip query strings from URLs.
 */
export function sanitizeDomSnapshot(html: string | null | undefined): string {
  if (!html) return "";
  let s = String(html);
  s = s.replace(/<!--[\s\S]*?-->/g, "");
  s = s.replace(/<(script|style|noscript|template|svg|canvas)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
  s = s.replace(/<(script|style|noscript|template|link|meta)\b[^>]*\/?>/gi, "");
  s = s.replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>/gi, "<!-- iframe removed -->");
  s = s.replace(/<iframe\b[^>]*\/?>/gi, "<!-- iframe removed -->");
  s = s.replace(/<(select|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "<!-- form field removed -->");
  s = s.replace(/<input\b[^>]*\/?>/gi, (m) => {
    const type = /type\s*=\s*["']?([a-z]+)/i.exec(m)?.[1]?.toLowerCase() ?? "text";
    if (type === "checkbox" || type === "radio") {
      // Keep consent state (checked / pre-checked) but drop any value.
      const checked = /\schecked\b/i.test(m) ? " checked" : "";
      const sensitive = SENSITIVE_ATTR_RE.test(m) ? " data-sensitive-removed" : "";
      return '<input type="' + type + '"' + checked + sensitive + ">";
    }
    return "<!-- input removed -->";
  });
  s = s.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  s = s.replace(/\b(href|src|action|formaction|data-[a-z-]+)\s*=\s*("([^"]*)"|'([^']*)')/gi, (_m, attr: string, _q: string, dq?: string, sq?: string) => {
    const v = (dq ?? sq ?? "").split(/[?#]/)[0] ?? "";
    return attr + '="' + v.replace(/"/g, "&quot;") + '"';
  });
  return s.trim();
}

// ------------------------------------------------------------------ canonical JSON + SHA-256

/** Deterministic canonical JSON: object keys sorted recursively, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalJson(v === undefined ? null : v)).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Recompute the integrity hash of a bundle (payload = bundle minus its integrity block). */
export async function verifyEvidenceBundle(bundle: EvidenceBundle | Record<string, unknown>): Promise<{ valid: boolean; expected: string; actual: string }> {
  const { integrity, ...payload } = bundle as EvidenceBundle;
  const actual = await sha256Hex(canonicalJson(payload));
  const expected = integrity?.sha256 ?? "";
  return { valid: actual === expected, expected, actual };
}

// ------------------------------------------------------------------ payload

function localTimestamp(d: Date, timeZone?: string): { text: string; tz: string } {
  let tz = timeZone ?? "UTC";
  try {
    if (!timeZone) tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    /* ignore */
  }
  try {
    const text = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
      timeZoneName: "short",
    }).format(d);
    return { text, tz };
  } catch {
    return { text: d.toISOString(), tz: "UTC" };
  }
}

function stripUrl(u: string): string {
  return (u || "").split(/[?#]/)[0]!;
}

function toLine(l: { label: string; amountCents: number; category: FeeCategory; firstSeenStage: CheckoutStage }): EvidenceLineItem {
  return { label: l.label, amountCents: l.amountCents, category: l.category, firstSeenStage: l.firstSeenStage };
}

export function buildEvidencePayload(input: EvidenceInput): EvidencePayload {
  const s = input.session;
  const now = input.now ?? new Date();
  const local = localTimestamp(now, input.timeZone);
  const raw: EvidencePayload = {
    schema: EVIDENCE_SCHEMA,
    metadata: {
      generatedAtUtc: now.toISOString(),
      generatedAtLocal: local.text,
      localTimeZone: local.tz,
      merchantDomain: domainOnly(s.origin),
      extensionVersion: input.extensionVersion,
      sessionId: s.sessionId,
      checkoutStage: s.stage,
      zeroEgressAttestation: ZERO_EGRESS_ATTESTATION,
      piiScrubbed: true,
      paymentFieldsExcluded: true,
    },
    priceProgression: (s.steps ?? []).map((st) => ({
      stage: st.stage,
      url: stripUrl(st.url),
      observedAtIso: new Date(st.observedAt).toISOString(),
      advertisedPriceCents: st.advertisedPriceCents,
      subtotalCents: st.subtotalCents,
      totalCents: st.totalCents,
      lineItems: (st.lineItems ?? []).map(toLine),
    })),
    feeClassification: {
      advertisedPriceCents: s.advertisedPriceCents,
      currentTotalCents: s.currentTotalCents,
      legitimateTaxCents: s.legitimateTaxCents,
      shippingCents: s.shippingCents,
      junkFeesCents: s.junkFeesCents,
      dripFeeRatioPct: s.dripFeeRatioPct,
      lineItems: (s.lineItems ?? []).map(toLine),
    },
    trapFindings: (s.findings ?? []).map((f) => ({
      kind: f.kind,
      stage: f.stage,
      summary: f.summary,
      confidence: f.confidence,
      ...(typeof f.amountCents === "number" ? { amountCents: f.amountCents } : {}),
      ...(f.timerVerdict ? { timerVerdict: f.timerVerdict } : {}),
      ...(f.evidence ? { evidence: f.evidence } : {}),
    })),
    timerVerdict: s.timerVerdict ?? null,
    domSnapshot: sanitizeDomSnapshot(input.domSnapshot),
  };
  const discovered = discoverBuyerNamesInObject([raw, raw.domSnapshot.replace(/<br\s*\/?>/gi, "\n")]);
  const names = [...(input.knownBuyerNames ?? []), ...discovered];
  const scrubOpts: ScrubOptions = { escapeHtml: false, ...(names.length ? { knownBuyerNames: names } : {}) };
  // The DOM snapshot is scrubbed as HTML text (escaped afterwards by the HTML renderer).
  const snapshot = scrubPiiText(raw.domSnapshot, scrubOpts);
  const scrubbed = scrubPiiObject({ ...raw, domSnapshot: "" }, scrubOpts);
  return { ...scrubbed, domSnapshot: snapshot };
}

export async function buildEvidenceBundle(input: EvidenceInput): Promise<EvidenceBundle> {
  const payload = buildEvidencePayload(input);
  const sha256 = await sha256Hex(canonicalJson(payload));
  return {
    ...payload,
    integrity: { algorithm: "SHA-256", canonicalization: "sorted-keys compact JSON (UTF-8)", sha256 },
  };
}

export function evidenceJsonString(bundle: EvidenceBundle): string {
  return JSON.stringify(bundle, null, 2) + "\n";
}

// ------------------------------------------------------------------ HTML report

function money(c: number | null | undefined): string {
  if (c === null || c === undefined) return "\u2013";
  return (c < 0 ? "-$" : "$") + (Math.abs(c) / 100).toFixed(2);
}

const CATEGORY_LABEL: Record<string, string> = {
  item: "Item",
  statutory_tax: "Statutory tax",
  statutory_deposit: "Statutory deposit",
  shipping: "Shipping",
  discount: "Discount",
  junk_fee: "Junk fee",
  addon: "Add-on",
  subtotal: "Subtotal",
  total: "Total",
  unknown: "Unclassified",
};

function lineRows(lines: EvidenceLineItem[]): string {
  if (!lines.length) return '<tr><td colspan="4" class="muted">No line items captured.</td></tr>';
  return lines
    .map(
      (l) =>
        '<tr class="cat-' +
        escapeXml(l.category) +
        '"><td>' +
        escapeXml(l.label) +
        '</td><td class="num">' +
        money(l.amountCents) +
        "</td><td>" +
        escapeXml(CATEGORY_LABEL[l.category] ?? l.category) +
        "</td><td>" +
        escapeXml(l.firstSeenStage) +
        "</td></tr>",
    )
    .join("\n");
}

/** Self-contained HTML report (inline CSS, no scripts, no external resources). All dynamic text escaped. */
export function renderEvidenceHtml(bundle: EvidenceBundle): string {
  const m = bundle.metadata;
  const f = bundle.feeClassification;
  const e = escapeXml;
  const steps = bundle.priceProgression
    .map(
      (st) =>
        "<h3>Step: " +
        e(st.stage) +
        "</h3><p class=\"muted\">" +
        e(st.url) +
        " &middot; observed " +
        e(st.observedAtIso) +
        " &middot; total " +
        money(st.totalCents) +
        '</p><table><thead><tr><th>Line item</th><th>Amount</th><th>Class</th><th>First seen</th></tr></thead><tbody>' +
        lineRows(st.lineItems) +
        "</tbody></table>",
    )
    .join("\n");
  const findings = bundle.trapFindings.length
    ? "<ul>" +
      bundle.trapFindings
        .map(
          (t) =>
            "<li><strong>" +
            e(t.kind) +
            "</strong> (" +
            e(t.stage) +
            "): " +
            e(t.summary) +
            (typeof t.amountCents === "number" ? " &middot; " + money(t.amountCents) : "") +
            (t.timerVerdict ? " &middot; verdict: " + e(t.timerVerdict) : "") +
            "</li>",
        )
        .join("\n") +
      "</ul>"
    : '<p class="muted">No drip-fee, consent-trap or urgency findings recorded.</p>';

  return (
    "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\n" +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data:">\n' +
    "<title>PriceTruth Evidence Bundle &ndash; " +
    e(m.merchantDomain) +
    "</title>\n<style>" +
    "body{font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;margin:0;background:#f6f7f9;color:#1d2330}" +
    "header{background:#1f2a44;color:#fff;padding:18px 28px}header h1{margin:0;font-size:22px}header p{margin:4px 0 0;opacity:.85}" +
    "main{max-width:980px;margin:20px auto;padding:0 20px}section{background:#fff;border:1px solid #dde1e8;border-radius:8px;padding:16px 20px;margin:0 0 16px}" +
    "h2{font-size:17px;margin:0 0 10px}h3{font-size:14px;margin:14px 0 4px;text-transform:capitalize}" +
    "table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:6px 8px;border-bottom:1px solid #eef0f4;text-align:left}td.num{text-align:right;font-variant-numeric:tabular-nums;font-family:ui-monospace,Menlo,Consolas,monospace}" +
    "tr.cat-junk_fee td{color:#b42318;font-weight:600}dl{display:grid;grid-template-columns:220px 1fr;gap:4px 12px;margin:0}dt{font-weight:600}dd{margin:0}" +
    ".muted{color:#667;font-size:12px}.hash{font-family:ui-monospace,Menlo,Consolas,monospace;word-break:break-all;background:#f3f5f9;padding:8px;border-radius:6px}" +
    "pre{white-space:pre-wrap;word-break:break-word;background:#f8f9fb;border:1px solid #eef0f4;padding:10px;font-size:11px;max-height:480px;overflow:auto}" +
    "</style></head><body>\n" +
    "<header><h1>PriceTruth &ndash; FTC / State AG / Chargeback Evidence Bundle</h1><p>" +
    e(m.merchantDomain) +
    " &middot; " +
    e(m.generatedAtUtc) +
    "</p></header>\n<main>\n" +
    "<section><h2>Audit metadata</h2><dl>" +
    "<dt>Generated (UTC)</dt><dd>" + e(m.generatedAtUtc) + "</dd>" +
    "<dt>Generated (local)</dt><dd>" + e(m.generatedAtLocal) + " (" + e(m.localTimeZone) + ")</dd>" +
    "<dt>Merchant domain</dt><dd>" + e(m.merchantDomain) + "</dd>" +
    "<dt>Extension version</dt><dd>" + e(m.extensionVersion) + "</dd>" +
    "<dt>Checkout stage</dt><dd>" + e(m.checkoutStage) + "</dd>" +
    "<dt>Zero-egress attestation</dt><dd>" + e(m.zeroEgressAttestation) + "</dd>" +
    "<dt>Privacy</dt><dd>Buyer PII scrubbed deterministically; payment-card/CVV inputs and payment iframes excluded.</dd>" +
    "</dl></section>\n" +
    "<section><h2>Fee classification breakdown</h2><dl>" +
    "<dt>Advertised price</dt><dd>" + money(f.advertisedPriceCents) + "</dd>" +
    "<dt>Checkout total</dt><dd>" + money(f.currentTotalCents) + "</dd>" +
    "<dt>Statutory tax / deposits</dt><dd>" + money(f.legitimateTaxCents) + "</dd>" +
    "<dt>Shipping</dt><dd>" + money(f.shippingCents) + "</dd>" +
    "<dt>Junk drip fees</dt><dd>" + money(f.junkFeesCents) + "</dd>" +
    "<dt>Drip-Fee Ratio</dt><dd>+" + e(String(f.dripFeeRatioPct)) + "% (junk fees &divide; advertised price)</dd>" +
    '</dl><table><thead><tr><th>Line item</th><th>Amount</th><th>Class</th><th>First seen</th></tr></thead><tbody>' +
    lineRows(f.lineItems) +
    "</tbody></table></section>\n" +
    "<section><h2>Line-item price progression (product &rarr; cart &rarr; shipping &rarr; review)</h2>" +
    (steps || '<p class="muted">No steps recorded.</p>') +
    "</section>\n" +
    "<section><h2>Detected trap findings</h2>" +
    findings +
    (bundle.timerVerdict ? '<p>Urgency timer verdict: <strong>' + e(bundle.timerVerdict) + "</strong></p>" : "") +
    "</section>\n" +
    "<section><h2>Sanitized DOM snapshot</h2><p class=\"muted\">Scripts, styles, iframes and form-field values removed; buyer PII redacted.</p><pre>" +
    (bundle.domSnapshot ? e(bundle.domSnapshot) : "(no DOM snapshot captured)") +
    "</pre></section>\n" +
    "<section><h2>Integrity</h2><p>Algorithm: " +
    e(bundle.integrity.algorithm) +
    " &middot; Canonicalization: " +
    e(bundle.integrity.canonicalization) +
    '</p><p class="hash" id="pt-sha256">' +
    e(bundle.integrity.sha256) +
    '</p><p class="muted">To verify: take the accompanying JSON bundle, remove the "integrity" object, serialize the remainder as compact JSON with object keys sorted recursively (UTF-8), and compute SHA-256. The digest must equal the value above.</p></section>\n' +
    "</main></body></html>\n"
  );
}

/** File-name safe timestamp, e.g. 20261222T160300Z. */
export function evidenceFileStem(bundle: EvidenceBundle): string {
  const ts = bundle.metadata.generatedAtUtc.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const domain = bundle.metadata.merchantDomain.replace(/[^a-z0-9.-]/gi, "_") || "merchant";
  return "pricetruth-evidence-" + domain + "-" + ts;
}
