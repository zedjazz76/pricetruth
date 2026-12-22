/**
 * PriceTruth Payload-vs-UI Recurring-Consent & Pre-Checked Add-On Auditor (Milestone 3).
 *
 * 1. Scans checkout DOM (including open Shadow DOM, strictly skipping sensitive payment elements)
 *    for pre-checked optional add-on checkboxes (warranty, VIP membership, insurance, auto-ship, etc.).
 * 2. Audits non-payment checkout payloads (from MAIN-world page_bridge.ts fetch/XHR summaries and
 *    from non-payment HTML <form> hidden inputs) against visible UI offer copy ("One-time purchase"
 *    vs recurring=true / auto_renew=true / billing_interval=monthly).
 * 3. Strictly read-only: never mutates forms, checkboxes, or requests; never reads payment fields.
 */
import type { CheckoutStage, RuntimeMessage, TrapFinding } from "../shared/types";
import { isPaymentFrame, isSensitivePaymentElement } from "../shared/payment_boundary";
import { parseMoneyToCents } from "../shared/fee_classifier";
import { collectElements, detectStage } from "./price_observer";
import recurringRules from "../../rules/recurring_keys.json";

export const BRIDGE_CHANNEL = "PRICETRUTH_BRIDGE_V1";

const ALLOWLIST = new Set(recurringRules.allowlistedKeys.map(normalizeKey));
const BOOL_KEYS = new Set(recurringRules.booleanRecurringKeys.map(normalizeKey));
const INTERVAL_KEYS = new Set(recurringRules.intervalKeys.map(normalizeKey));
const RECURRING_VALS = new Set(recurringRules.recurringValues.map((v) => v.toLowerCase()));
const NON_RECURRING_VALS = new Set(recurringRules.nonRecurringValues.map((v) => v.toLowerCase()));
const FORBIDDEN_PATTERNS = recurringRules.forbiddenKeyPatterns.map((p) => p.toLowerCase());
const ADDON_KEYWORDS = recurringRules.precheckedAddonKeywords.map((k) => k.toLowerCase());
const IGNORED_CHECKBOX_KEYWORDS = recurringRules.ignoredCheckboxKeywords.map((k) => k.toLowerCase());

const ONE_TIME_UI_RE =
  /\b(one[\s-]?time(?:\s+(?:purchase|payment|fee|charge|order))?|single\s+payment|no\s+subscription|not\s+a\s+subscription|pay\s+once|lifetime\s+access)\b/i;
const RECURRING_UI_RE =
  /\b(billed\s+(?:monthly|annually|yearly|weekly|quarterly)|renews?\s+automatically|auto[\s-]?renews?|per\s+month|\/(?:mo|month|yr|year)\b|monthly\s+subscription|recurring\s+(?:billing|payment|charge))\b/i;

export interface PayloadSummaryResult {
  matchedKeys: Record<string, string | number | boolean>;
  indicatesRecurring: boolean;
  reasons: string[];
}

export interface UiOfferClaim {
  claimsOneTime: boolean;
  disclosesRecurring: boolean;
  matchedOneTimeText: string | null;
}

export function normalizeKey(k: string): string {
  return k.trim().toLowerCase().replace(/[-\s]+/g, "_");
}

export function isForbiddenPayloadKey(k: string): boolean {
  const low = k.trim().toLowerCase();
  for (const p of FORBIDDEN_PATTERNS) {
    if (low.includes(p)) return true;
  }
  return false;
}

function sanitizeScalar(v: unknown): string | number | boolean | null {
  if (typeof v === "boolean") return v;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") return v.slice(0, 80);
  return null;
}

function collectAllowlisted(
  obj: unknown,
  out: Record<string, string | number | boolean>,
  depth = 0,
  budget = { count: 0 },
): void {
  if (!obj || typeof obj !== "object" || depth > 5 || budget.count > 200) return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < Math.min(obj.length, 30); i++) {
      collectAllowlisted(obj[i], out, depth + 1, budget);
    }
    return;
  }
  const rec = obj as Record<string, unknown>;
  for (const rawKey of Object.keys(rec)) {
    if (++budget.count > 200) return;
    if (isForbiddenPayloadKey(rawKey)) continue;
    const norm = normalizeKey(rawKey);
    const val = rec[rawKey];
    if (ALLOWLIST.has(norm)) {
      const scalar = sanitizeScalar(val);
      if (scalar !== null) out[norm] = scalar;
      else if (val && typeof val === "object") collectAllowlisted(val, out, depth + 1, budget);
    } else if (val && typeof val === "object") {
      collectAllowlisted(val, out, depth + 1, budget);
    }
  }
}

export function analyzeAllowlistedKeys(
  matchedKeys: Record<string, string | number | boolean>,
): PayloadSummaryResult {
  const sanitized: Record<string, string | number | boolean> = {};
  const reasons: string[] = [];

  for (const [rawK, rawV] of Object.entries(matchedKeys)) {
    if (isForbiddenPayloadKey(rawK)) continue;
    const k = normalizeKey(rawK);
    if (!ALLOWLIST.has(k)) continue;
    const v = sanitizeScalar(rawV);
    if (v === null) continue;
    sanitized[k] = v;

    const strVal = String(v).trim().toLowerCase();
    if (NON_RECURRING_VALS.has(strVal)) continue;

    if (BOOL_KEYS.has(k)) {
      if (v === true || v === 1 || strVal === "true" || strVal === "1" || strVal === "yes" || strVal === "on") {
        reasons.push(k + "=" + String(v));
      }
    } else if (INTERVAL_KEYS.has(k)) {
      if (RECURRING_VALS.has(strVal) || v === true) {
        reasons.push(k + "=" + String(v));
      }
    } else if (k === "trial_days" && typeof v === "number" && v > 0) {
      reasons.push(k + "=" + String(v));
    }
  }

  return {
    matchedKeys: sanitized,
    indicatesRecurring: reasons.length > 0,
    reasons,
  };
}

/**
 * Pure allowlisted payload extractor for JSON strings, URLSearchParams, FormData, or plain objects.
 * Immediately ignores and never forwards payment/PII keys.
 */
export function extractAllowlistedPayload(rawBody: unknown): PayloadSummaryResult {
  const matched: Record<string, string | number | boolean> = {};
  try {
    if (typeof rawBody === "string") {
      const trimmed = rawBody.trim();
      if (trimmed && trimmed.length <= 131072) {
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          collectAllowlisted(JSON.parse(trimmed), matched);
        } else if (trimmed.includes("=")) {
          const params = new URLSearchParams(trimmed);
          params.forEach((v, k) => {
            if (!isForbiddenPayloadKey(k) && ALLOWLIST.has(normalizeKey(k))) {
              matched[normalizeKey(k)] = v.slice(0, 80);
            }
          });
        }
      }
    } else if (typeof URLSearchParams !== "undefined" && rawBody instanceof URLSearchParams) {
      rawBody.forEach((v, k) => {
        if (!isForbiddenPayloadKey(k) && ALLOWLIST.has(normalizeKey(k))) {
          matched[normalizeKey(k)] = v.slice(0, 80);
        }
      });
    } else if (typeof FormData !== "undefined" && rawBody instanceof FormData) {
      rawBody.forEach((v, k) => {
        if (typeof v === "string" && !isForbiddenPayloadKey(k) && ALLOWLIST.has(normalizeKey(k))) {
          matched[normalizeKey(k)] = v.slice(0, 80);
        }
      });
    } else if (rawBody && typeof rawBody === "object") {
      collectAllowlisted(rawBody, matched);
    }
  } catch {
    /* ignore malformed payloads */
  }
  return analyzeAllowlistedKeys(matched);
}

/** Inspect visible non-payment UI copy for "one-time purchase" vs recurring billing disclosures. */
export function detectUiOfferClaim(source: Document | Element | string): UiOfferClaim {
  let text = "";
  if (typeof source === "string") {
    text = source;
  } else {
    const elements = collectElements(source);
    const snippets: string[] = [];
    for (const el of elements) {
      if (isSensitivePaymentElement(el)) continue;
      const tag = el.tagName.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "noscript" || tag === "iframe") continue;
      // Prefer offer/checkout copy elements and leaf text blocks
      const isOfferHint =
        el.matches?.('[data-testid="offer-label"], .offer, [data-ui-offer], form, p, span, h1, h2, h3, label, button') ??
        false;
      if (!isOfferHint) continue;
      const attrOffer = el.getAttribute?.("data-ui-offer");
      if (attrOffer) snippets.push(attrOffer);
      if (el.children.length <= 2) {
        const t = (el.textContent ?? "").replace(/\s+/g, " ").trim();
        if (t && t.length <= 240) snippets.push(t);
      }
    }
    text = snippets.join(" | ");
  }
  const oneTimeMatch = ONE_TIME_UI_RE.exec(text);
  const disclosesRecurring = RECURRING_UI_RE.test(text);
  return {
    claimsOneTime: Boolean(oneTimeMatch),
    disclosesRecurring,
    matchedOneTimeText: oneTimeMatch ? oneTimeMatch[0] : null,
  };
}

export function evaluatePayloadVsUi(
  payload: PayloadSummaryResult,
  uiClaim: UiOfferClaim,
  stage: CheckoutStage,
  transport: "fetch" | "xhr" | "form",
  now = Date.now(),
): TrapFinding | null {
  if (!payload.indicatesRecurring) return null;
  if (!uiClaim.claimsOneTime || uiClaim.disclosesRecurring) return null;

  const reasonStr = payload.reasons.join(", ");
  const evidence: Record<string, string | number | boolean | null> = {
    transport,
    uiClaim: uiClaim.matchedOneTimeText ?? "one-time purchase",
    payloadFlags: reasonStr,
  };
  for (const [k, v] of Object.entries(payload.matchedKeys)) {
    evidence["key_" + k] = v;
  }

  return {
    id: "recurring-mismatch-" + transport + "-" + payload.reasons.sort().join("|"),
    kind: "recurring_payload_mismatch",
    stage,
    detectedAt: now,
    summary:
      'UI claims "' +
      (uiClaim.matchedOneTimeText ?? "One-time purchase") +
      '", but ' +
      transport.toUpperCase() +
      " checkout payload sends " +
      reasonStr,
    confidence: 0.98,
    evidence,
  };
}

function checkboxLabelText(el: Element): string {
  const aria = el.getAttribute("aria-label");
  if (aria && aria.trim()) return aria.replace(/\s+/g, " ").trim();

  const labelledBy = el.getAttribute("aria-labelledby");
  if (labelledBy && el.ownerDocument) {
    const parts = labelledBy
      .split(/\s+/)
      .map((id) => el.ownerDocument?.getElementById(id)?.textContent?.trim() ?? "")
      .filter(Boolean);
    if (parts.length) return parts.join(" ").replace(/\s+/g, " ").trim();
  }

  const closestLabel = el.closest?.("label");
  if (closestLabel) return (closestLabel.textContent ?? "").replace(/\s+/g, " ").trim();

  const id = el.getAttribute("id");
  if (id && el.ownerDocument) {
    const forLabel = el.ownerDocument.querySelector('label[for="' + id.replace(/"/g, "") + '"]');
    if (forLabel) return (forLabel.textContent ?? "").replace(/\s+/g, " ").trim();
  }

  return (el.parentElement?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
}

/**
 * Scan DOM + open Shadow DOM for pre-checked optional add-on checkboxes.
 * Strictly skips sensitive payment elements and required legal/address checkboxes.
 */
export function scanPrecheckedAddons(
  root: Document | ShadowRoot | Element,
  stage: CheckoutStage,
  now = Date.now(),
): TrapFinding[] {
  const elements = collectElements(root);
  const findings: TrapFinding[] = [];
  const seen = new Set<string>();

  for (const el of elements) {
    if (isSensitivePaymentElement(el)) continue;
    const tag = el.tagName.toLowerCase();
    const isNativeChecked =
      tag === "input" &&
      (el.getAttribute("type") ?? "").toLowerCase() === "checkbox" &&
      ((el as HTMLInputElement).checked || el.hasAttribute("checked"));
    const isAriaChecked =
      (el.getAttribute("role") ?? "").toLowerCase() === "checkbox" &&
      (el.getAttribute("aria-checked") ?? "").toLowerCase() === "true";

    if (!isNativeChecked && !isAriaChecked) continue;

    const label = checkboxLabelText(el);
    const lowLabel = label.toLowerCase();
    if (!lowLabel) continue;
    if (IGNORED_CHECKBOX_KEYWORDS.some((kw) => lowLabel.includes(kw))) continue;

    const nameAttr = (el.getAttribute("name") ?? "").toLowerCase();
    const idAttr = (el.getAttribute("id") ?? "").toLowerCase();
    const fieldsetLegend = (el.closest?.("fieldset")?.querySelector("legend")?.textContent ?? "").toLowerCase();
    const combined = lowLabel + " " + nameAttr + " " + idAttr + " " + fieldsetLegend;

    const hasAddonAttr = el.hasAttribute("data-addon-cents");
    const matchesKeyword = ADDON_KEYWORDS.some((kw) => combined.includes(kw));
    if (!hasAddonAttr && !matchesKeyword) continue;

    let amountCents: number | undefined;
    const rawCents = el.getAttribute("data-addon-cents");
    if (rawCents && /^\d+$/.test(rawCents.trim())) {
      amountCents = Number(rawCents.trim());
    } else {
      const moneyMatch = /\+?\s*\$[0-9,]+(?:\.[0-9]{2})?/.exec(label);
      if (moneyMatch) {
        const parsed = parseMoneyToCents(moneyMatch[0].replace(/^\+/, ""));
        if (parsed !== null && parsed > 0) amountCents = parsed;
      }
    }

    const dedupeKey = (idAttr || nameAttr || lowLabel.slice(0, 60)).trim();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const priceTag = amountCents !== undefined ? " (+$" + (amountCents / 100).toFixed(2) + ")" : "";
    findings.push({
      id: "prechecked-addon-" + dedupeKey.replace(/[^a-z0-9_-]+/g, "-"),
      kind: "prechecked_addon",
      stage,
      detectedAt: now,
      summary: "Pre-checked optional add-on: " + label.slice(0, 120) + (label.includes("$") ? "" : priceTag),
      confidence: 0.96,
      ...(amountCents !== undefined ? { amountCents } : {}),
      evidence: {
        checkboxName: el.getAttribute("name") ?? el.getAttribute("id") ?? null,
        label: label.slice(0, 140),
        amountCents: amountCents ?? null,
      },
    });
  }

  return findings;
}

/**
 * Scan non-payment HTML <form> elements for hidden recurring inputs that contradict visible UI copy.
 */
export function scanHiddenRecurringForms(
  root: Document | ShadowRoot | Element,
  stage: CheckoutStage,
  now = Date.now(),
): TrapFinding[] {
  const elements = collectElements(root);
  const findings: TrapFinding[] = [];
  const docUiClaim = detectUiOfferClaim(root as Document | Element);

  for (const el of elements) {
    if (el.tagName.toLowerCase() !== "form") continue;
    const action = el.getAttribute("action") ?? "";
    if (action) {
      try {
        const resolved = new URL(action, typeof location !== "undefined" ? location.href : "http://127.0.0.1/").href;
        if (isPaymentFrame(resolved)) continue;
      } catch {
        /* ignore */
      }
    }

    const hiddenInputs = Array.from(el.querySelectorAll('input[type="hidden"]'));
    if (!hiddenInputs.length) continue;

    const matched: Record<string, string | number | boolean> = {};
    for (const inp of hiddenInputs) {
      if (isSensitivePaymentElement(inp)) continue;
      const name = inp.getAttribute("name") ?? "";
      if (!name || isForbiddenPayloadKey(name)) continue;
      const norm = normalizeKey(name);
      if (ALLOWLIST.has(norm)) {
        matched[norm] = ((inp as HTMLInputElement).value ?? inp.getAttribute("value") ?? "").slice(0, 80);
      }
    }

    const summary = analyzeAllowlistedKeys(matched);
    if (!summary.indicatesRecurring) continue;

    const formUiClaim = detectUiOfferClaim(el);
    const effectiveUi: UiOfferClaim = {
      claimsOneTime: formUiClaim.claimsOneTime || docUiClaim.claimsOneTime,
      disclosesRecurring: formUiClaim.disclosesRecurring || docUiClaim.disclosesRecurring,
      matchedOneTimeText: formUiClaim.matchedOneTimeText ?? docUiClaim.matchedOneTimeText,
    };

    const finding = evaluatePayloadVsUi(summary, effectiveUi, stage, "form", now);
    if (finding) findings.push(finding);
  }

  return findings;
}

function sendFindings(findings: TrapFinding[], stage: CheckoutStage): void {
  if (!findings.length) return;
  const fixtureId = document.documentElement?.getAttribute("data-fixture") ?? null;
  const msg: RuntimeMessage = {
    type: "PT_TRAP_FINDINGS",
    origin: location.origin,
    path: location.pathname,
    stage,
    fixtureId,
    findings,
  };
  try {
    void chrome.runtime.sendMessage(msg).catch(() => undefined);
  } catch {
    /* extension context invalidated */
  }
}

export function startConsentAuditor(): void {
  if (typeof window === "undefined" || window !== window.top) return;
  if (isPaymentFrame(location.href)) return;

  const reported = new Set<string>();
  const currentStage = (): CheckoutStage => detectStage(document, location.pathname) ?? "review";

  const emitNew = (items: TrapFinding[], stage: CheckoutStage): void => {
    const fresh = items.filter((f) => {
      if (reported.has(f.id)) return false;
      reported.add(f.id);
      return true;
    });
    if (fresh.length) sendFindings(fresh, stage);
  };

  const runDomScan = (): void => {
    const stage = currentStage();
    const addons = scanPrecheckedAddons(document, stage);
    const formTraps = scanHiddenRecurringForms(document, stage);
    emitNew([...addons, ...formTraps], stage);
  };

  // Listen for allowlisted fetch/XHR summaries from MAIN-world page_bridge.ts
  window.addEventListener("message", (ev: MessageEvent) => {
    try {
      if (ev.source !== window || !ev.data || typeof ev.data !== "object") return;
      const d = ev.data as Record<string, unknown>;
      if (d["channel"] !== BRIDGE_CHANNEL || d["kind"] !== "payload_summary") return;
      const rawSummary = d["summary"];
      if (!rawSummary || typeof rawSummary !== "object") return;
      const transport = d["transport"] === "xhr" ? "xhr" : "fetch";
      const payload = analyzeAllowlistedKeys(rawSummary as Record<string, string | number | boolean>);
      const uiClaim = detectUiOfferClaim(document);
      const stage = currentStage();
      const finding = evaluatePayloadVsUi(payload, uiClaim, stage, transport);
      if (finding) emitNew([finding], stage);
    } catch {
      /* fail-open */
    }
  });

  // Passive read-only submit observer for dynamically populated non-payment forms
  document.addEventListener(
    "submit",
    (ev) => {
      try {
        const form = ev.target;
        if (!form || !(form instanceof HTMLFormElement)) return;
        const stage = currentStage();
        const formTraps = scanHiddenRecurringForms(form, stage);
        emitNew(formTraps, stage);
      } catch {
        /* fail-open */
      }
    },
    true,
  );

  runDomScan();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", runDomScan, { once: true });
  }

  let debounce: ReturnType<typeof setTimeout> | null = null;
  const obs = new MutationObserver(() => {
    if (debounce) return;
    debounce = setTimeout(() => {
      debounce = null;
      runDomScan();
    }, 150);
  });
  const target = document.body ?? document.documentElement;
  if (target) obs.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ["checked", "aria-checked"] });
}
