/**
 * PriceTruth MAIN-world read-only bridge (Milestone 3).
 * Runs at document_start in top-frame non-payment contexts ONLY (world: "MAIN" in manifest.json).
 *
 * STRICT SECURITY & PAYMENT BOUNDARY:
 * 1. Immediately exits if window.location is a payment-processor domain or path (payment_denylist.json).
 * 2. Before inspecting ANY fetch/XHR call, checks the target URL against payment_denylist.json;
 *    payment URLs pass straight through untouched without ever reading headers or body.
 * 3. Extracts ONLY allowlisted recurring/billing keys (rules/recurring_keys.json) and NEVER reads or
 *    forwards any payment/PII key (card, cvv, pan, password, email, address, etc.).
 * 4. Strictly read-only & fail-open: never mutates URLs, headers, bodies, or storage; raw bodies are
 *    discarded immediately without logging or persistence.
 */
import { isPaymentFrame } from "../shared/payment_boundary";
import recurringRules from "../../rules/recurring_keys.json";

export const BRIDGE_CHANNEL = "PRICETRUTH_BRIDGE_V1";

const ALLOWLIST = new Set(recurringRules.allowlistedKeys.map((k) => normalizeKey(k)));
const FORBIDDEN_PATTERNS = recurringRules.forbiddenKeyPatterns.map((p) => p.toLowerCase());
const TIMER_KEY_RE = /(timer|countdown|expir|deadline|promo_end|deal_end|offer_end|sale_end|hold_end|offer_timer|flash_sale)/i;

/** Normalize a payload key: trim, lowercase, collapse runs of hyphens/whitespace to "_". */
export function normalizeKey(k: string): string {
  return k.trim().toLowerCase().replace(/[-\s]+/g, "_");
}

function isForbiddenKey(k: string): boolean {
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

function collectFromObject(
  obj: unknown,
  out: Record<string, string | number | boolean>,
  depth = 0,
  budget = { count: 0 },
): void {
  if (!obj || typeof obj !== "object" || depth > 5 || budget.count > 200) return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < Math.min(obj.length, 30); i++) {
      collectFromObject(obj[i], out, depth + 1, budget);
    }
    return;
  }
  const rec = obj as Record<string, unknown>;
  for (const rawKey of Object.keys(rec)) {
    if (++budget.count > 200) return;
    if (isForbiddenKey(rawKey)) continue;
    const norm = normalizeKey(rawKey);
    const val = rec[rawKey];
    if (ALLOWLIST.has(norm)) {
      const scalar = sanitizeScalar(val);
      if (scalar !== null) {
        out[norm] = scalar;
      } else if (val && typeof val === "object") {
        collectFromObject(val, out, depth + 1, budget);
      }
    } else if (val && typeof val === "object") {
      // Recurse into non-sensitive containers (e.g. "checkout", "order", "item", "data")
      collectFromObject(val, out, depth + 1, budget);
    }
  }
}

function extractAllowlistedSummary(body: unknown): Record<string, string | number | boolean> | null {
  if (body == null) return null;
  const out: Record<string, string | number | boolean> = {};
  try {
    if (typeof body === "string") {
      const trimmed = body.trim();
      if (!trimmed || trimmed.length > 131072) return null;
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        const parsed: unknown = JSON.parse(trimmed);
        collectFromObject(parsed, out);
      } else if (trimmed.includes("=")) {
        const params = new URLSearchParams(trimmed);
        params.forEach((v, k) => {
          if (isForbiddenKey(k)) return;
          const norm = normalizeKey(k);
          if (ALLOWLIST.has(norm)) out[norm] = v.slice(0, 80);
        });
      }
    } else if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
      body.forEach((v, k) => {
        if (isForbiddenKey(k)) return;
        const norm = normalizeKey(k);
        if (ALLOWLIST.has(norm)) out[norm] = v.slice(0, 80);
      });
    } else if (typeof FormData !== "undefined" && body instanceof FormData) {
      body.forEach((v, k) => {
        if (typeof v !== "string" || isForbiddenKey(k)) return;
        const norm = normalizeKey(k);
        if (ALLOWLIST.has(norm)) out[norm] = v.slice(0, 80);
      });
    }
  } catch {
    return null;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function resolveUrl(input: unknown): string {
  try {
    if (typeof input === "string") return new URL(input, window.location.href).href;
    if (typeof URL !== "undefined" && input instanceof URL) return input.href;
    if (typeof Request !== "undefined" && input instanceof Request) return input.url;
  } catch {
    /* ignore */
  }
  return "";
}

function safePath(href: string): string {
  try {
    return new URL(href).pathname;
  } catch {
    return "/";
  }
}

/** Parse a timer deadline stored as epoch seconds/millis or an ISO-8601 string. Returns ms or null. */
export function parseTimerTimestamp(raw: string): number | null {
  const s = raw.trim();
  if (!s || s.length > 64) return null;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return s.length <= 10 ? n * 1000 : n;
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const parsed = Date.parse(s);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function postToContent(payload: Record<string, unknown>): void {
  try {
    const targetOrigin =
      window.location.origin && window.location.origin !== "null" ? window.location.origin : "*";
    window.postMessage({ channel: BRIDGE_CHANNEL, ...payload }, targetOrigin);
  } catch {
    /* fail-open */
  }
}

function installBridge(): void {
  if (typeof window === "undefined" || window !== window.top) return;
  if (isPaymentFrame(window.location.href)) return;
  const marker = "__pricetruth_bridge_v1__";
  const win = window as unknown as Record<string, unknown>;
  if (win[marker]) return;
  win[marker] = true;

  // Snapshot existing timer-named storage keys at document_start before page scripts run.
  const preExistingLocal = new Set<string>();
  const preExistingSession = new Set<string>();
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && TIMER_KEY_RE.test(k)) preExistingLocal.add(k);
    }
  } catch {
    /* ignore */
  }
  try {
    for (let i = 0; i < window.sessionStorage.length; i++) {
      const k = window.sessionStorage.key(i);
      if (k && TIMER_KEY_RE.test(k)) preExistingSession.add(k);
    }
  } catch {
    /* ignore */
  }

  // 1. Read-only fetch wrapper
  if (typeof window.fetch === "function") {
    const nativeFetch = window.fetch;
    window.fetch = function pricetruthFetch(
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> {
      try {
        const href = resolveUrl(input);
        if (href && !isPaymentFrame(href)) {
          const method = (
            init?.method ??
            (typeof Request !== "undefined" && input instanceof Request ? input.method : "GET")
          ).toUpperCase();
          if (method !== "GET" && method !== "HEAD" && init?.body !== undefined) {
            const summary = extractAllowlistedSummary(init.body);
            if (summary) {
              postToContent({
                kind: "payload_summary",
                transport: "fetch",
                method,
                urlPath: safePath(href),
                summary,
                observedAt: Date.now(),
              });
            }
          }
        }
      } catch {
        /* fail-open: never interfere with native fetch */
      }
      return nativeFetch.apply(this, arguments as unknown as [RequestInfo | URL, RequestInit?]);
    };
  }

  // 2. Read-only XMLHttpRequest wrapper
  if (typeof XMLHttpRequest !== "undefined" && XMLHttpRequest.prototype) {
    const xhrMeta = new WeakMap<XMLHttpRequest, { method: string; href: string }>();
    const nativeOpen = XMLHttpRequest.prototype.open;
    const nativeSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function pricetruthXhrOpen(
      method: string,
      url: string | URL,
    ): void {
      try {
        const href = resolveUrl(url);
        xhrMeta.set(this, { method: String(method || "GET").toUpperCase(), href });
      } catch {
        /* fail-open */
      }
      return nativeOpen.apply(this, arguments as unknown as Parameters<typeof nativeOpen>);
    };

    XMLHttpRequest.prototype.send = function pricetruthXhrSend(
      body?: Document | XMLHttpRequestBodyInit | null,
    ): void {
      try {
        const meta = xhrMeta.get(this);
        if (meta && meta.href && !isPaymentFrame(meta.href) && meta.method !== "GET" && meta.method !== "HEAD") {
          const summary = extractAllowlistedSummary(body);
          if (summary) {
            postToContent({
              kind: "payload_summary",
              transport: "xhr",
              method: meta.method,
              urlPath: safePath(meta.href),
              summary,
              observedAt: Date.now(),
            });
          }
        }
      } catch {
        /* fail-open */
      }
      return nativeSend.apply(this, arguments as unknown as [Document | XMLHttpRequestBodyInit | null | undefined]);
    };
  }

  // Small in-memory buffer of timer-named storage writes from early page parse so document_idle
  // content script never misses a timer written before its message listener attaches.
  const recentTimerWrites: Array<Record<string, unknown>> = [];
  window.addEventListener("message", (ev) => {
    try {
      if (ev.source !== window || !ev.data || typeof ev.data !== "object") return;
      const d = ev.data as Record<string, unknown>;
      if (d["channel"] === BRIDGE_CHANNEL && d["kind"] === "request_timer_writes") {
        for (const item of recentTimerWrites) postToContent(item);
      }
    } catch {
      /* fail-open */
    }
  });

  // 3. Read-only Storage.prototype.setItem observer for timer-named keys only
  if (typeof Storage !== "undefined" && Storage.prototype && typeof Storage.prototype.setItem === "function") {
    const nativeSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function pricetruthSetItem(key: string, value: string): void {
      try {
        if (typeof key === "string" && typeof value === "string" && TIMER_KEY_RE.test(key) && !isForbiddenKey(key)) {
          const deadlineMs = parseTimerTimestamp(value);
          if (deadlineMs !== null && deadlineMs > Date.now() - 60000) {
            const isLocal = this === window.localStorage;
            const isSession = this === window.sessionStorage;
            if (isLocal || isSession) {
              const existedBeforeLoad = isLocal ? preExistingLocal.has(key) : preExistingSession.has(key);
              const evt = {
                kind: "storage_timer_write",
                storage: isLocal ? "local" : "session",
                key: key.slice(0, 64),
                deadlineMs,
                writtenAt: Date.now(),
                existedBeforeLoad,
              };
              recentTimerWrites.push(evt);
              if (recentTimerWrites.length > 10) recentTimerWrites.shift();
              postToContent(evt);
            }
          }
        }
      } catch {
        /* fail-open */
      }
      return nativeSetItem.apply(this, arguments as unknown as [string, string]);
    };
  }
}

installBridge();
