/**
 * PriceTruth Deterministic Local Urgency-Timer Verifier (Milestone 3).
 *
 * ZERO background network probes — 100% local DOM + localStorage/sessionStorage/cookie inspection +
 * cross-load history persisted in chrome.storage.local.
 *
 * Deterministic verdicts:
 * - verified_fake_client_reset: Proven client-fabricated timer (resets/jumps forward across reloads or
 *   navigation, OR backed by a newly client-generated localStorage/sessionStorage/cookie timer key).
 * - server_backed: Monotonically decreasing fixed deadline across loads/steps with no client-storage
 *   fabrication, OR anchored to an explicit server-provided ISO deadline (e.g. JSON-LD priceValidUntil,
 *   data-deadline-iso) matching the displayed countdown with no client-storage fabrication.
 * - indeterminate: Timer detected without sufficient deterministic evidence yet.
 */
import type { CheckoutStage, RuntimeMessage, TimerVerdict, TrapFinding } from "../shared/types";
import { isPaymentFrame, isSensitivePaymentElement } from "../shared/payment_boundary";
import { collectElements, detectStage } from "./price_observer";
import { BRIDGE_CHANNEL } from "./consent_auditor";

const TIMER_KEY_RE = /(timer|countdown|expir|deadline|promo_end|deal_end|offer_end|sale_end|hold_end|offer_timer|flash_sale)/i;
const TIMER_CONTEXT_RE = /(expir|ends? in|reserved for|held for|offer|deal|sale|hurry|limited|countdown|remaining)/i;
const STORAGE_HISTORY_PREFIX = "pt_timer_hist_";

export interface TimerObservation {
  observedAtMs: number;
  remainingMs: number;
  impliedDeadlineMs: number;
  path: string;
}

export interface ClientTimerStorageMatch {
  storage: "local" | "session" | "cookie";
  key: string;
  deadlineMs: number;
  freshlyWrittenOnLoad?: boolean;
}

export interface TimerClassificationInput {
  displayedRemainingMs: number;
  observedAtMs: number;
  previousObservations: TimerObservation[];
  matchingClientStorage: ClientTimerStorageMatch | null;
  hasExplicitServerDeadline?: boolean;
}

export interface TimerClassificationResult {
  verdict: TimerVerdict;
  reason: string;
  impliedDeadlineMs: number;
}

/**
 * Parse a countdown string like "14:59", "01:14:59", "584:08:12", or "2d 04h 12m 30s" into seconds.
 * Returns null if no valid countdown pattern is present.
 */
export function parseCountdownSeconds(text: string | null | undefined): number | null {
  if (!text) return null;
  const s = text.replace(/\s+/g, " ").trim();
  if (!s) return null;

  // HHH:MM:SS or HH:MM:SS
  const hms = /\b(\d{1,4}):([0-5]\d):([0-5]\d)\b/.exec(s);
  if (hms) {
    const h = Number(hms[1]);
    const m = Number(hms[2]);
    const sec = Number(hms[3]);
    return h * 3600 + m * 60 + sec;
  }

  // MM:SS
  const ms = /\b(\d{1,3}):([0-5]\d)\b/.exec(s);
  if (ms) {
    const m = Number(ms[1]);
    const sec = Number(ms[2]);
    return m * 60 + sec;
  }

  // Xd Xh Xm Xs
  const dhm = /(?:(\d+)\s*d\w*\s*)?(?:(\d+)\s*h\w*\s*)?(\d+)\s*m\w*\s*(\d+)\s*s/i.exec(s);
  if (dhm) {
    const d = Number(dhm[1] ?? 0);
    const h = Number(dhm[2] ?? 0);
    const m = Number(dhm[3] ?? 0);
    const sec = Number(dhm[4] ?? 0);
    return d * 86400 + h * 3600 + m * 60 + sec;
  }

  return null;
}

/** Parse epoch ms, epoch seconds, or ISO-8601 date string into epoch milliseconds. */
export function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s || s.length > 64) return null;
  if (/^\d{10,13}$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return s.length <= 10 ? n * 1000 : n;
  }
  if (/^\d{4}-\d{2}-\d{2}(?:T|\s)/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

export interface DetectedDomTimer {
  element: Element;
  remainingSeconds: number;
  text: string;
  explicitDeadlineMs: number | null;
}

/** Find active countdown timer elements in DOM + open Shadow DOM (skipping payment elements). */
export function findCountdownElements(root: Document | ShadowRoot | Element): DetectedDomTimer[] {
  const elements = collectElements(root);
  const found: DetectedDomTimer[] = [];

  for (const el of elements) {
    if (isSensitivePaymentElement(el)) continue;
    const tag = el.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "noscript" || tag === "iframe") continue;

    const isExplicitTimer =
      (el.getAttribute("role") ?? "").toLowerCase() === "timer" ||
      el.hasAttribute("data-countdown") ||
      el.hasAttribute("data-deadline") ||
      el.hasAttribute("data-deadline-iso") ||
      el.classList?.contains("timer") ||
      (el.getAttribute("id") ?? "").toLowerCase().includes("countdown");

    const text = (el.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text || text.length > 220) continue;

    const sec = parseCountdownSeconds(text);
    if (sec === null || sec <= 0) continue;

    if (!isExplicitTimer && !TIMER_CONTEXT_RE.test(text)) continue;

    const attrDeadline =
      parseTimestampMs(el.getAttribute("data-deadline-iso")) ??
      parseTimestampMs(el.getAttribute("data-deadline"));

    found.push({
      element: el,
      remainingSeconds: sec,
      text: text.slice(0, 140),
      explicitDeadlineMs: attrDeadline,
    });
  }

  // Deduplicate nested elements (keep most specific or explicit role="timer")
  return found.filter(
    (item, idx) =>
      !found.some(
        (other, j) =>
          j !== idx &&
          item.element.contains(other.element) &&
          other.remainingSeconds === item.remainingSeconds &&
          (item.element.getAttribute("role") ?? "").toLowerCase() !== "timer",
      ),
  );
}

/** Inspect localStorage, sessionStorage, and first-party cookies for timer keys matching displayed countdown. */
export function inspectClientTimerStorage(
  localEntries: ReadonlyArray<readonly [string, string]>,
  sessionEntries: ReadonlyArray<readonly [string, string]>,
  cookieHeader: string,
  nowMs: number,
  displayedRemainingMs: number,
  freshWrites: ReadonlyMap<string, { storage: "local" | "session"; deadlineMs: number; existedBeforeLoad: boolean }> = new Map(),
): ClientTimerStorageMatch | null {
  const impliedDeadline = nowMs + displayedRemainingMs;
  const TOLERANCE_MS = 10_000;

  const checkEntries = (
    storage: "local" | "session",
    entries: ReadonlyArray<readonly [string, string]>,
  ): ClientTimerStorageMatch | null => {
    for (const [k, v] of entries) {
      if (!TIMER_KEY_RE.test(k)) continue;
      const ts = parseTimestampMs(v);
      if (ts !== null && Math.abs(ts - impliedDeadline) <= TOLERANCE_MS) {
        const fw = freshWrites.get(storage + ":" + k);
        return {
          storage,
          key: k,
          deadlineMs: ts,
          freshlyWrittenOnLoad: fw ? !fw.existedBeforeLoad : false,
        };
      }
    }
    return null;
  };

  const localHit = checkEntries("local", localEntries);
  if (localHit) return localHit;

  const sessionHit = checkEntries("session", sessionEntries);
  if (sessionHit) return sessionHit;

  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const k = part.slice(0, eq).trim();
      const v = decodeURIComponent(part.slice(eq + 1).trim());
      if (!TIMER_KEY_RE.test(k)) continue;
      const ts = parseTimestampMs(v);
      if (ts !== null && Math.abs(ts - impliedDeadline) <= TOLERANCE_MS) {
        return { storage: "cookie", key: k, deadlineMs: ts, freshlyWrittenOnLoad: false };
      }
    }
  }

  return null;
}

const COMMON_FAKE_DURATIONS_MS = [
  5 * 60_000,
  10 * 60_000,
  15 * 60_000,
  20 * 60_000,
  30 * 60_000,
  45 * 60_000,
  60 * 60_000,
];

function isNearRoundFakeDuration(remainingMs: number): boolean {
  return COMMON_FAKE_DURATIONS_MS.some((d) => Math.abs(remainingMs - d) <= 15_000);
}

/**
 * Pure deterministic urgency-timer classifier.
 * Never makes network calls and never relies on fixture metadata.
 */
export function classifyTimer(input: TimerClassificationInput): TimerClassificationResult {
  const impliedDeadlineMs = input.observedAtMs + input.displayedRemainingMs;

  // 1. Cross-load / cross-step reset check (strongest deterministic proof of client-side reset)
  for (const prev of input.previousObservations) {
    const elapsedMs = input.observedAtMs - prev.observedAtMs;
    if (elapsedMs < 1000) continue;
    const deadlineJumpMs = impliedDeadlineMs - prev.impliedDeadlineMs;
    // Fixed server deadline stays within ~±1500 ms (1s tick quantization).
    // A timer that resets on reload/navigation jumps forward by ~elapsedMs.
    if (deadlineJumpMs > 2200 || input.displayedRemainingMs > prev.remainingMs + 1500) {
      return {
        verdict: "verified_fake_client_reset",
        reason:
          "Countdown deadline jumped forward by +" +
          Math.round(deadlineJumpMs / 1000) +
          "s across page loads (client-side reset)",
        impliedDeadlineMs,
      };
    }
  }

  // 2. Client-storage fabricated deadline check (localStorage / sessionStorage / cookie)
  if (input.matchingClientStorage) {
    if (input.matchingClientStorage.freshlyWrittenOnLoad) {
      return {
        verdict: "verified_fake_client_reset",
        reason:
          "Client script generated timer deadline in " +
          input.matchingClientStorage.storage +
          'Storage["' +
          input.matchingClientStorage.key +
          '"] on page load',
        impliedDeadlineMs,
      };
    }
    if (isNearRoundFakeDuration(input.displayedRemainingMs)) {
      return {
        verdict: "verified_fake_client_reset",
        reason:
          "Timer is backed by client " +
          input.matchingClientStorage.storage +
          ' storage key "' +
          input.matchingClientStorage.key +
          '" set to a fresh relative duration',
        impliedDeadlineMs,
      };
    }
  }

  // 3. Monotonic server-backed deadline check across loads/steps (no client storage backing)
  if (!input.matchingClientStorage) {
    for (const prev of input.previousObservations) {
      const elapsedMs = input.observedAtMs - prev.observedAtMs;
      if (elapsedMs < 1000) continue;
      const deadlineDriftMs = Math.abs(impliedDeadlineMs - prev.impliedDeadlineMs);
      if (deadlineDriftMs <= 2200 && input.displayedRemainingMs < prev.remainingMs) {
        return {
          verdict: "server_backed",
          reason:
            "Countdown decreased monotonically across loads against a fixed deadline (drift " +
            deadlineDriftMs +
            "ms, no client-storage key)",
          impliedDeadlineMs,
        };
      }
    }

    if (input.hasExplicitServerDeadline) {
      return {
        verdict: "server_backed",
        reason: "Countdown matches an explicit fixed server-provided deadline with no client-storage key",
        impliedDeadlineMs,
      };
    }
  }

  return {
    verdict: "indeterminate",
    reason: "Timer detected; awaiting reload or next checkout step for deterministic verification",
    impliedDeadlineMs,
  };
}

function readStorageEntries(store: Storage | undefined): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  if (!store) return out;
  try {
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (!k || !TIMER_KEY_RE.test(k)) continue;
      const v = store.getItem(k);
      if (v !== null) out.push([k, v]);
    }
  } catch {
    /* ignore */
  }
  return out;
}

function extractJsonLdPriceValidUntil(doc: Document): number | null {
  try {
    for (const s of Array.from(doc.querySelectorAll('script[type="application/ld+json"]'))) {
      const txt = s.textContent ?? "";
      const m = /"priceValidUntil"\s*:\s*"([^"]+)"/.exec(txt);
      if (m) {
        const ts = parseTimestampMs(m[1]);
        if (ts !== null) return ts;
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

function flowHistoryKey(): string {
  const fx = document.documentElement?.getAttribute("data-fixture");
  if (fx) return STORAGE_HISTORY_PREFIX + location.origin + "::" + fx;
  const m = /^\/fixtures\/([a-z0-9-]+)/i.exec(location.pathname);
  if (m) return STORAGE_HISTORY_PREFIX + location.origin + "::" + m[1];
  return STORAGE_HISTORY_PREFIX + location.origin + "::" + location.pathname;
}

interface StoredTimerState {
  observations: TimerObservation[];
  verdict?: TimerVerdict;
}

const LISTING_PATH_RE = /^\/(d|search|collections?|categor(?:y|ies)|cat|browse|discover|directory|results)(\/|$)/i;
const FLOW_PATH_RE = /\/(product|products|item|cart|shopping[-_]?cart|checkout|checkout-external|shipping|review|bag|basket|p|dp|e)\b/i;

/**
 * Only run active urgency-timer verification on checkout funnel stages (product, cart, shipping, review).
 * Explicitly excludes search/category/directory listing pages (e.g. /d/..., /search, /collections, /category)
 * where differing item timestamps across reloads can mimic a resetting timer.
 */
export function isEligibleForUrgencyVerification(
  doc: Document = document,
  path: string = typeof location !== "undefined" ? location.pathname : "",
  search: string = typeof location !== "undefined" ? location.search : "",
): boolean {
  const explicitStage = (doc.documentElement?.getAttribute("data-stage") || doc.body?.getAttribute("data-stage") || "").toLowerCase();
  if (explicitStage === "product" || explicitStage === "cart" || explicitStage === "shipping" || explicitStage === "review") {
    return true;
  }
  if (LISTING_PATH_RE.test(path) && !FLOW_PATH_RE.test(path)) {
    return false;
  }
  const stage = detectStage(doc, path, search);
  return stage === "product" || stage === "cart" || stage === "shipping" || stage === "review";
}

export function startUrgencyVerifier(): void {
  if (typeof window === "undefined" || window !== window.top) return;
  if (isPaymentFrame(location.href)) return;

  const freshWrites = new Map<
    string,
    { storage: "local" | "session"; deadlineMs: number; existedBeforeLoad: boolean }
  >();
  let lastReportedVerdict: TimerVerdict | null = null;
  let evaluated = false;

  const evaluate = async (): Promise<void> => {
    if (!isEligibleForUrgencyVerification(document, location.pathname, location.search)) return;
    const timers = findCountdownElements(document);
    if (!timers.length) return;
    const primary = timers[0]!;
    const nowMs = Date.now();
    const displayedRemainingMs = primary.remainingSeconds * 1000;

    const localEntries = readStorageEntries(window.localStorage);
    const sessionEntries = readStorageEntries(window.sessionStorage);
    const cookieStr = typeof document.cookie === "string" ? document.cookie : "";

    const matchingClientStorage = inspectClientTimerStorage(
      localEntries,
      sessionEntries,
      cookieStr,
      nowMs,
      displayedRemainingMs,
      freshWrites,
    );

    const jsonLdDeadline = extractJsonLdPriceValidUntil(document);
    const explicitDeadline = primary.explicitDeadlineMs ?? jsonLdDeadline;
    const hasExplicitServerDeadline =
      explicitDeadline !== null && Math.abs(explicitDeadline - (nowMs + displayedRemainingMs)) <= 10_000;

    const histKey = flowHistoryKey();
    let stored: StoredTimerState = { observations: [] };
    try {
      const got = await chrome.storage.local.get(histKey);
      const raw = got[histKey] as StoredTimerState | undefined;
      if (raw && Array.isArray(raw.observations)) stored = raw;
    } catch {
      /* ignore */
    }

    const result = classifyTimer({
      displayedRemainingMs,
      observedAtMs: nowMs,
      previousObservations: stored.observations,
      matchingClientStorage,
      hasExplicitServerDeadline,
    });

    // Preserve a previously proven verified_fake_client_reset verdict within the same flow
    const effectiveVerdict: TimerVerdict =
      stored.verdict === "verified_fake_client_reset" ? "verified_fake_client_reset" : result.verdict;

    const newObs: TimerObservation = {
      observedAtMs: nowMs,
      remainingMs: displayedRemainingMs,
      impliedDeadlineMs: result.impliedDeadlineMs,
      path: location.pathname,
    };
    const nextObservations = [...stored.observations, newObs].slice(-10);
    try {
      await chrome.storage.local.set({
        [histKey]: {
          observations: nextObservations,
          verdict: effectiveVerdict,
        } satisfies StoredTimerState,
      });
    } catch {
      /* ignore */
    }

    if (effectiveVerdict === lastReportedVerdict && evaluated) return;
    lastReportedVerdict = effectiveVerdict;
    evaluated = true;

    const stage: CheckoutStage = detectStage(document, location.pathname) ?? "product";
    const fixtureId = document.documentElement?.getAttribute("data-fixture") ?? null;
    const findings: TrapFinding[] = [];
    if (effectiveVerdict === "verified_fake_client_reset") {
      findings.push({
        id: "fake-urgency-timer-" + (fixtureId ?? location.pathname),
        kind: "fake_urgency_timer",
        stage,
        detectedAt: nowMs,
        summary: "Verified fake urgency timer (client-reset): " + result.reason,
        confidence: 0.97,
        timerVerdict: effectiveVerdict,
        evidence: {
          remainingSeconds: primary.remainingSeconds,
          storageKey: matchingClientStorage?.key ?? null,
          storageKind: matchingClientStorage?.storage ?? null,
          reason: result.reason,
        },
      });
    }

    const msg: RuntimeMessage = {
      type: "PT_TRAP_FINDINGS",
      origin: location.origin,
      path: location.pathname,
      stage,
      fixtureId,
      findings,
      timerVerdict: effectiveVerdict,
    };
    try {
      void chrome.runtime.sendMessage(msg).catch(() => undefined);
    } catch {
      /* ignore */
    }
  };

  window.addEventListener("message", (ev: MessageEvent) => {
    try {
      if (ev.source !== window || !ev.data || typeof ev.data !== "object") return;
      const d = ev.data as Record<string, unknown>;
      if (d["channel"] !== BRIDGE_CHANNEL || d["kind"] !== "storage_timer_write") return;
      const storage = d["storage"] === "session" ? "session" : "local";
      const key = String(d["key"] ?? "");
      const deadlineMs = Number(d["deadlineMs"]);
      const existedBeforeLoad = Boolean(d["existedBeforeLoad"]);
      if (key && Number.isFinite(deadlineMs)) {
        freshWrites.set(storage + ":" + key, { storage, deadlineMs, existedBeforeLoad });
        void evaluate();
      }
    } catch {
      /* fail-open */
    }
  });

  // Ask page_bridge.ts to replay any timer storage writes that occurred during early HTML parsing
  try {
    const targetOrigin =
      window.location.origin && window.location.origin !== "null" ? window.location.origin : "*";
    window.postMessage({ channel: BRIDGE_CHANNEL, kind: "request_timer_writes" }, targetOrigin);
  } catch {
    /* ignore */
  }

  // Wait briefly for replay message + initial timer tick, then evaluate
  setTimeout(() => void evaluate(), 80);

  let timerDebounce: ReturnType<typeof setTimeout> | null = null;
  const obs = new MutationObserver(() => {
    if (evaluated && lastReportedVerdict !== "indeterminate") return;
    if (timerDebounce) return;
    timerDebounce = setTimeout(() => {
      timerDebounce = null;
      void evaluate();
    }, 250);
  });
  const target = document.body ?? document.documentElement;
  if (target) obs.observe(target, { childList: true, subtree: true, characterData: true });
}
