/**
 * Pure checkout-funnel state machine (Milestone 2): product -> cart -> shipping -> review.
 * No chrome APIs here so it is unit-testable; the service worker handles persistence and badges.
 */
import type { BadgeState, CheckoutSession, CheckoutStage, FeeLineItem, PriceStep, StageSnapshot, TimerVerdict, TrapFinding } from "./types";
import { classifyLineItem } from "./fee_classifier";

export const STAGE_ORDER: CheckoutStage[] = ["product", "cart", "shipping", "review"];

export const BADGE_CLEAN = "#1a7f37";
export const BADGE_AMBER = "#b54708";
export const BADGE_RED = "#b42318";

export function computeDripFeeRatioPct(junkFeesCents: number, advertisedPriceCents: number | null): number {
  if (!advertisedPriceCents || advertisedPriceCents <= 0) return 0;
  return Math.round((junkFeesCents / advertisedPriceCents) * 1000) / 10;
}

export function emptySession(tabId: number, origin: string, now: number, fixtureId: string | null = null): CheckoutSession {
  return {
    sessionId: "tab" + tabId + "-" + now.toString(36),
    origin,
    startedAt: now,
    updatedAt: now,
    stage: "product",
    advertisedPriceCents: null,
    currentTotalCents: null,
    legitimateTaxCents: 0,
    shippingCents: 0,
    junkFeesCents: 0,
    dripFeeRatioPct: 0,
    steps: [],
    lineItems: [],
    findings: [],
    fixtureId,
    tabId,
    advertisedSource: null,
    overheadSamplesMs: [],
    timerVerdict: null,
  };
}

/** Flow key: fixture id when present, otherwise the first path segment(s) of the origin's checkout. */
export function flowKeyOf(s: StageSnapshot): string | null {
  if (s.fixtureId) return s.fixtureId;
  const m = /^\/fixtures\/([a-z0-9-]+)/i.exec(s.path);
  return m ? m[1]! : null;
}

function isNewFlow(prev: CheckoutSession, snap: StageSnapshot): boolean {
  if (prev.origin !== snap.origin) return true;
  const key = flowKeyOf(snap);
  if (key && prev.fixtureId && key !== prev.fixtureId) return true;
  // Returning to a product page after progressing into checkout starts a new flow,
  // unless it is the same product being revisited with the same advertised price.
  if (snap.stage === "product" && prev.stage !== "product") {
    if (key && prev.fixtureId && key === prev.fixtureId) return false;
    if (snap.advertisedPriceCents !== null && snap.advertisedPriceCents === prev.advertisedPriceCents && prev.steps.length <= 1) return false;
    return true;
  }
  return false;
}

export function classifyLines(lines: StageSnapshot["lines"], stage: CheckoutStage, previous: FeeLineItem[]): FeeLineItem[] {
  const firstSeen = new Map<string, CheckoutStage>();
  for (const p of previous) if (!firstSeen.has(p.label)) firstSeen.set(p.label, p.firstSeenStage);
  return lines.map((l) => {
    const c = classifyLineItem(l.label, l.amountCents, l.kindHint ? { kindHint: l.kindHint } : {});
    return {
      label: l.label,
      amountCents: l.amountCents,
      category: c.category,
      firstSeenStage: firstSeen.get(l.label) ?? stage,
      classifiedBy: c.classifiedBy,
    };
  });
}

export function applySnapshot(prev: CheckoutSession | null, snap: StageSnapshot, tabId = prev?.tabId ?? -1): CheckoutSession {
  const now = snap.observedAt || Date.now();
  let s: CheckoutSession;
  if (!prev || isNewFlow(prev, snap)) {
    s = emptySession(tabId, snap.origin, now, flowKeyOf(snap));
  } else {
    s = { ...prev, steps: [...prev.steps], lineItems: [...prev.lineItems], findings: [...prev.findings], overheadSamplesMs: [...(prev.overheadSamplesMs ?? [])] };
    if (!s.fixtureId) s.fixtureId = flowKeyOf(snap);
  }

  if (snap.stage === "product" && snap.advertisedPriceCents !== null && snap.advertisedPriceCents > 0) {
    s.advertisedPriceCents = snap.advertisedPriceCents;
    s.advertisedSource = snap.advertisedSource;
  } else if (s.advertisedPriceCents === null && snap.advertisedPriceCents !== null && snap.advertisedPriceCents > 0) {
    s.advertisedPriceCents = snap.advertisedPriceCents;
    s.advertisedSource = snap.advertisedSource;
  }

  const classified = snap.lines.length ? classifyLines(snap.lines, snap.stage, s.lineItems) : [];
  if (classified.length) s.lineItems = classified;

  // Fallback advertised price: item prices (+ explicit subtotal) when the product page was never observed.
  if (s.advertisedPriceCents === null && s.lineItems.length) {
    const items = s.lineItems.filter((l) => l.category === "item" || l.category === "unknown");
    const subtotal = s.lineItems.find((l) => l.category === "subtotal");
    if (items.length) s.advertisedPriceCents = items.reduce((a, l) => a + l.amountCents, 0);
    else if (subtotal) s.advertisedPriceCents = subtotal.amountCents;
    else if (snap.subtotalCents !== null) s.advertisedPriceCents = snap.subtotalCents;
  }

  if (classified.length || snap.totalCents !== null || snap.subtotalCents !== null) {
    let tax = 0;
    let shipping = 0;
    let junk = 0;
    let sumAll = 0;
    let totalRow: number | null = null;
    for (const l of s.lineItems) {
      if (l.category === "total") {
        totalRow = l.amountCents;
        continue;
      }
      if (l.category === "subtotal") continue;
      sumAll += l.amountCents;
      if (l.category === "statutory_tax" || l.category === "statutory_deposit") tax += l.amountCents;
      else if (l.category === "shipping") shipping += l.amountCents;
      else if (l.category === "junk_fee") junk += l.amountCents;
    }
    s.legitimateTaxCents = tax;
    s.shippingCents = shipping;
    s.junkFeesCents = junk;
    s.currentTotalCents = snap.totalCents ?? totalRow ?? (s.lineItems.length ? sumAll : (snap.subtotalCents ?? s.currentTotalCents));
  }

  s.dripFeeRatioPct = computeDripFeeRatioPct(s.junkFeesCents, s.advertisedPriceCents);

  // Stage only moves forward within a flow (revisiting cart from review keeps the furthest stage for display? no: record actual).
  s.stage = snap.stage;
  s.updatedAt = now;
  const step: PriceStep = {
    stage: snap.stage,
    url: snap.origin + snap.path,
    observedAt: now,
    advertisedPriceCents: s.advertisedPriceCents,
    subtotalCents: snap.subtotalCents,
    totalCents: s.currentTotalCents,
    lineItems: classified,
    observerOverheadMs: snap.observerOverheadMs,
  };
  const idx = s.steps.findIndex((x) => x.stage === snap.stage);
  if (idx >= 0) s.steps[idx] = step;
  else s.steps.push(step);
  s.steps.sort((a, b) => STAGE_ORDER.indexOf(a.stage) - STAGE_ORDER.indexOf(b.stage));
  s.overheadSamplesMs = [...(s.overheadSamplesMs ?? []), snap.observerOverheadMs].slice(-20);

  s.findings = s.findings.filter((f) => f.kind !== "drip_fee");
  if (s.junkFeesCents > 0) {
    const junkLines = s.lineItems.filter((l) => l.category === "junk_fee");
    s.findings.push({
      id: "drip-" + s.sessionId,
      kind: "drip_fee",
      stage: s.stage,
      detectedAt: now,
      summary: junkLines.map((l) => l.label).join(", ") + " (+" + s.dripFeeRatioPct + "%)",
      confidence: 1,
      amountCents: s.junkFeesCents,
    });
  }
  return s;
}

export interface TrapFindingsUpdate {
  origin: string;
  path: string;
  stage: CheckoutStage;
  fixtureId: string | null;
  findings: TrapFinding[];
  timerVerdict?: TimerVerdict | null;
  observedAt?: number;
}

export function applyTrapFindings(
  prev: CheckoutSession | null,
  update: TrapFindingsUpdate,
  tabId = prev?.tabId ?? -1,
): CheckoutSession {
  const now = update.observedAt || Date.now();
  const key = update.fixtureId ?? (/^\/fixtures\/([a-z0-9-]+)/i.exec(update.path)?.[1] ?? null);
  const startNew =
    !prev ||
    prev.origin !== update.origin ||
    (Boolean(key) && Boolean(prev.fixtureId) && key !== prev.fixtureId);

  const s: CheckoutSession = startNew
    ? emptySession(tabId, update.origin, now, key)
    : {
        ...prev!,
        steps: [...prev!.steps],
        lineItems: [...prev!.lineItems],
        findings: [...prev!.findings],
        overheadSamplesMs: [...(prev!.overheadSamplesMs ?? [])],
      };

  if (!s.fixtureId && key) s.fixtureId = key;
  s.updatedAt = now;

  // Merge findings deterministically by id (or kind+summary fallback) without dropping other kinds.
  const byKey = new Map<string, TrapFinding>();
  for (const f of s.findings) {
    byKey.set(f.id || f.kind + ":" + f.summary, f);
  }
  for (const f of update.findings) {
    byKey.set(f.id || f.kind + ":" + f.summary, f);
  }
  s.findings = Array.from(byKey.values());

  // Update timerVerdict: never downgrade a deterministic verdict to indeterminate within the same flow.
  if (update.timerVerdict !== undefined && update.timerVerdict !== null) {
    const existing = s.timerVerdict;
    const isDeterministic = (v: TimerVerdict | null | undefined) =>
      v === "verified_fake_client_reset" || v === "server_backed";
    if (!isDeterministic(existing) || isDeterministic(update.timerVerdict)) {
      // verified_fake_client_reset takes precedence if observed in the same flow.
      if (existing !== "verified_fake_client_reset" || update.timerVerdict === "verified_fake_client_reset") {
        s.timerVerdict = update.timerVerdict;
      }
    }
  }
  return s;
}

export function badgeFor(s: CheckoutSession | null): BadgeState {
  if (!s) return { text: "", color: BADGE_CLEAN, alert: false };
  if (s.junkFeesCents > 0) {
    const r = s.dripFeeRatioPct;
    const text = "+" + (Number.isInteger(r) ? String(r) : r.toFixed(1)) + "%";
    return { text, color: r >= 20 ? BADGE_RED : BADGE_AMBER, alert: true };
  }
  const hasRecurringTrap = s.findings.some((f) => f.kind === "recurring_payload_mismatch");
  if (hasRecurringTrap) {
    return { text: "!", color: BADGE_RED, alert: true };
  }
  const hasOtherTrap = s.findings.some(
    (f) => f.kind === "prechecked_addon" || f.kind === "fake_urgency_timer",
  );
  if (hasOtherTrap) {
    return { text: "!", color: BADGE_AMBER, alert: true };
  }
  if (s.steps.length === 0 && !s.timerVerdict) return { text: "", color: BADGE_CLEAN, alert: false };
  return { text: "0%", color: BADGE_CLEAN, alert: false };
}
