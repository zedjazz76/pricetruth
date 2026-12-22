/**
 * PriceTruth (INV-024) shared data model — local IndexedDB schema per Stage 7 PoC plan §4.
 * All monetary amounts are integer cents to keep arithmetic deterministic.
 */

export type CheckoutStage = "product" | "cart" | "shipping" | "review";

export type FeeCategory =
  | "item"
  | "statutory_tax"
  | "statutory_deposit"
  | "shipping"
  | "discount"
  | "junk_fee"
  | "addon"
  | "subtotal"
  | "total"
  | "unknown";

export interface FeeLineItem {
  label: string;
  amountCents: number;
  category: FeeCategory;
  /** Checkout stage at which this line item was first observed. */
  firstSeenStage: CheckoutStage;
  /** Rule id / pattern from rules/fee_taxonomy.json that produced the category. */
  classifiedBy?: string;
}

export interface PriceStep {
  stage: CheckoutStage;
  url: string;
  observedAt: number;
  /** Advertised / listed price captured on the product page, if known at this step. */
  advertisedPriceCents: number | null;
  subtotalCents: number | null;
  totalCents: number | null;
  lineItems: FeeLineItem[];
  /** Wall time spent by the content-script observer producing this step (performance.now delta). */
  observerOverheadMs?: number;
}

export type AdvertisedSource = "jsonld" | "meta" | "dom";

/** Raw line item as read from the page (classification happens in the background). */
export interface RawLineItem {
  label: string;
  amountCents: number;
  /** Optional structural hint from markup (e.g. data-line-kind). */
  kindHint?: FeeCategory;
}

/** Structured per-stage snapshot sent by the content-script price observer to the service worker. */
export interface StageSnapshot {
  stage: CheckoutStage;
  origin: string;
  /** Path only (query strings / fragments are dropped to avoid persisting tokens). */
  path: string;
  /** Fixture id when running against the local harness (data-fixture), else null. */
  fixtureId: string | null;
  advertisedPriceCents: number | null;
  advertisedSource: AdvertisedSource | null;
  subtotalCents: number | null;
  totalCents: number | null;
  lines: RawLineItem[];
  observerOverheadMs: number;
  observedAt: number;
  isTopFrame: boolean;
}

export type TrapKind =
  | "drip_fee"
  | "prechecked_addon"
  | "recurring_payload_mismatch"
  | "fake_urgency_timer";

export type TimerVerdict = "verified_fake_client_reset" | "indeterminate" | "server_backed";

export interface TrapFinding {
  id: string;
  kind: TrapKind;
  stage: CheckoutStage;
  detectedAt: number;
  /** Human-readable, PII-free summary. */
  summary: string;
  confidence: number; // 0..1
  amountCents?: number;
  timerVerdict?: TimerVerdict;
  evidence?: Record<string, string | number | boolean | null>;
}

export interface CheckoutSession {
  sessionId: string;
  origin: string;
  startedAt: number;
  updatedAt: number;
  stage: CheckoutStage;
  advertisedPriceCents: number | null;
  currentTotalCents: number | null;
  legitimateTaxCents: number;
  shippingCents: number;
  junkFeesCents: number;
  dripFeeRatioPct: number;
  steps: PriceStep[];
  lineItems: FeeLineItem[];
  findings: TrapFinding[];
  /** Local fixture id / flow key used to detect the start of a new checkout flow. */
  fixtureId?: string | null;
  tabId?: number;
  advertisedSource?: AdvertisedSource | null;
  /** Per-step observer overhead samples (ms). */
  overheadSamplesMs?: number[];
  /** Latest deterministic urgency-timer verdict observed in this flow, if any. */
  timerVerdict?: TimerVerdict | null;
}

export interface BadgeState {
  text: string;
  color: string;
  alert: boolean;
}

export interface ShareCardLine {
  label: string;
  amountCents: number;
  category: FeeCategory;
}

export interface ShareCardData {
  merchantDomain: string;
  listedPriceCents: number;
  checkoutTotalCents: number;
  legitimateTaxCents: number;
  shippingCents: number;
  junkFeesCents: number;
  dripFeeRatioPct: number;
  lines: ShareCardLine[];
  findings: string[];
  generatedAtIso: string;
  /** Always true once the PII scrubber has run. */
  piiScrubbed: boolean;
}

export type SavingsUserAction = "abandoned" | "unchecked_trap" | "proceeded_informed";

export interface SavingsLedgerEntry {
  id: string;
  dateIso: string;
  merchantDomain: string;
  avoidedJunkFeesCents: number;
  avoidedRecurringCents: number;
  userAction: SavingsUserAction;
}

/** Messages exchanged between content script, service worker and popup (local runtime messaging only). */
export type RuntimeMessage =
  | { type: "PT_CONTENT_ACTIVE"; frameUrl: string; isTopFrame: boolean }
  | { type: "PT_GET_STATUS" }
  | { type: "PT_STAGE_SNAPSHOT"; snapshot: StageSnapshot }
  | { type: "PT_GET_SESSION"; tabId?: number }
  | {
      type: "PT_TRAP_FINDINGS";
      origin: string;
      path: string;
      stage: CheckoutStage;
      fixtureId: string | null;
      findings: TrapFinding[];
      timerVerdict?: TimerVerdict | null;
    }
  | { type: "PT_CAPTURE_DOM" }
  | { type: "PT_GET_DOM_SNAPSHOT"; tabId?: number }
  | { type: "PT_RECORD_SAVINGS"; tabId?: number; userAction: SavingsUserAction };

export interface ExtensionStatus {
  version: string;
  milestone: string;
  zeroEgress: true;
  activeTabs: number[];
}
