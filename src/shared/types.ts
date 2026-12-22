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
  | { type: "PT_GET_STATUS" };

export interface ExtensionStatus {
  version: string;
  milestone: string;
  zeroEgress: true;
  activeTabs: number[];
}
