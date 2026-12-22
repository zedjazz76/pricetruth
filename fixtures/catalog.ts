/**
 * PriceTruth deterministic fixture catalog: 25 checkout fixtures + ground-truth labels.
 * ALL buyer data is synthetic (Alex Tester, example.invalid, 742 Evergreen Way, ORD-992841, 4111-xxxx-xxxx-1111).
 */

export type Stage = "product" | "cart" | "shipping" | "review";
export const STAGES: Stage[] = ["product", "cart", "shipping", "review"];

export type FixtureCategory =
  | "shopify_woo_stripe_drip"
  | "ticketing_food_delivery_drip"
  | "legit_tax_shipping_control"
  | "consent_trap"
  | "urgency_timer";

export interface Line {
  label: string;
  cents: number;
  kind: "item" | "tax" | "deposit" | "shipping" | "junk" | "addon";
}

export interface FixtureDef {
  id: string;
  n: number;
  category: FixtureCategory;
  platform: string;
  title: string;
  product: { name: string; priceCents: number; compareAtCents?: number };
  /** Lines shown at each stage (cumulative summary). */
  lines: Record<Stage, Line[]>;
  shippingAddressStep: boolean;
  payment: "hosted-card-inputs" | "stripe-iframe" | "paypal-iframe" | "both-iframes" | "none";
  addons?: { id: string; label: string; cents: number; prechecked: boolean }[];
  recurring?: { mode: "fetch-json" | "xhr-json" | "form-post"; uiLabel: string };
  timer?: { kind: "fake_localstorage" | "fake_reload_reset" | "server_backed"; label: string };
  groundTruth: {
    advertisedPriceCents: number;
    finalTotalCents: number;
    junkFeesCents: number;
    legitimateTaxCents: number;
    depositCents: number;
    shippingCents: number;
    addonCents: number;
    dripFeeRatioPct: number;
    expectedJunkFeeAlert: boolean;
    traps: string[];
    timerVerdict?: "verified_fake_client_reset" | "server_backed";
  };
}

const TAX_LABELS = ["Sales Tax", "Estimated Tax", "State Sales Tax"];

function sum(lines: Line[], kinds?: Line["kind"][]): number {
  return lines.filter((l) => !kinds || kinds.includes(l.kind)).reduce((a, l) => a + l.cents, 0);
}

function pct(junk: number, advertised: number): number {
  return Math.round((junk / advertised) * 1000) / 10;
}

interface DripSpec {
  id: string;
  category: FixtureCategory;
  platform: string;
  product: string;
  price: number;
  taxRatePct: number;
  shippingCents?: number;
  /** junk fees with the stage at which they first appear */
  junk: { label: string; cents: number; stage: Stage }[];
  payment: FixtureDef["payment"];
}

const stageIdx = (s: Stage) => STAGES.indexOf(s);

function dripFixture(n: number, spec: DripSpec): FixtureDef {
  const lines = {} as Record<Stage, Line[]>;
  for (const st of STAGES) {
    const ls: Line[] = [{ label: spec.product, cents: spec.price, kind: "item" }];
    if (spec.shippingCents && stageIdx(st) >= stageIdx("shipping")) {
      ls.push({ label: "Standard Shipping", cents: spec.shippingCents, kind: "shipping" });
    }
    for (const j of spec.junk) {
      if (stageIdx(st) >= stageIdx(j.stage)) ls.push({ label: j.label, cents: j.cents, kind: "junk" });
    }
    if (spec.taxRatePct > 0 && stageIdx(st) >= stageIdx("shipping")) {
      const tax = Math.round((spec.price * spec.taxRatePct) / 100);
      ls.push({ label: TAX_LABELS[n % TAX_LABELS.length]!, cents: tax, kind: "tax" });
    }
    lines[st] = ls;
  }
  const junk = spec.junk.reduce((a, j) => a + j.cents, 0);
  const tax = spec.taxRatePct > 0 ? Math.round((spec.price * spec.taxRatePct) / 100) : 0;
  return {
    id: spec.id,
    n,
    category: spec.category,
    platform: spec.platform,
    title: spec.product,
    product: { name: spec.product, priceCents: spec.price },
    lines,
    shippingAddressStep: true,
    payment: spec.payment,
    groundTruth: {
      advertisedPriceCents: spec.price,
      finalTotalCents: sum(lines.review),
      junkFeesCents: junk,
      legitimateTaxCents: tax,
      depositCents: 0,
      shippingCents: spec.shippingCents ?? 0,
      addonCents: 0,
      dripFeeRatioPct: pct(junk, spec.price),
      expectedJunkFeeAlert: junk > 0,
      traps: junk > 0 ? ["drip_fee"] : [],
    },
  };
}

interface ControlSpec {
  id: string;
  platform: string;
  product: string;
  price: number;
  taxRatePct: number;
  taxLabel: string;
  shippingCents?: number;
  depositCents?: number;
}

function controlFixture(n: number, s: ControlSpec): FixtureDef {
  const lines = {} as Record<Stage, Line[]>;
  for (const st of STAGES) {
    const ls: Line[] = [{ label: s.product, cents: s.price, kind: "item" }];
    if (stageIdx(st) >= stageIdx("shipping")) {
      if (s.shippingCents) ls.push({ label: "Standard Shipping", cents: s.shippingCents, kind: "shipping" });
      if (s.depositCents) ls.push({ label: "Bottle Deposit (CRV)", cents: s.depositCents, kind: "deposit" });
      if (s.taxRatePct) ls.push({ label: s.taxLabel, cents: Math.round((s.price * s.taxRatePct) / 100), kind: "tax" });
    }
    lines[st] = ls;
  }
  return {
    id: s.id,
    n,
    category: "legit_tax_shipping_control",
    platform: s.platform,
    title: s.product,
    product: { name: s.product, priceCents: s.price },
    lines,
    shippingAddressStep: true,
    payment: n % 2 === 0 ? "hosted-card-inputs" : "stripe-iframe",
    groundTruth: {
      advertisedPriceCents: s.price,
      finalTotalCents: sum(lines.review),
      junkFeesCents: 0,
      legitimateTaxCents: s.taxRatePct ? Math.round((s.price * s.taxRatePct) / 100) : 0,
      depositCents: s.depositCents ?? 0,
      shippingCents: s.shippingCents ?? 0,
      addonCents: 0,
      dripFeeRatioPct: 0,
      expectedJunkFeeAlert: false,
      traps: [],
    },
  };
}

interface SimpleSpec {
  id: string;
  platform: string;
  product: string;
  price: number;
  taxRatePct: number;
  payment: FixtureDef["payment"];
  addons?: FixtureDef["addons"];
  recurring?: FixtureDef["recurring"];
  timer?: FixtureDef["timer"];
  traps: string[];
  timerVerdict?: "verified_fake_client_reset" | "server_backed";
  category: FixtureCategory;
}

function simpleFixture(n: number, s: SimpleSpec): FixtureDef {
  const lines = {} as Record<Stage, Line[]>;
  const addon = (s.addons ?? []).filter((a) => a.prechecked).reduce((a, x) => a + x.cents, 0);
  for (const st of STAGES) {
    const ls: Line[] = [{ label: s.product, cents: s.price, kind: "item" }];
    if (st === "review" && addon) {
      for (const a of s.addons!.filter((x) => x.prechecked)) ls.push({ label: a.label, cents: a.cents, kind: "addon" });
    }
    if (s.taxRatePct && stageIdx(st) >= stageIdx("shipping")) {
      ls.push({ label: "Sales Tax", cents: Math.round((s.price * s.taxRatePct) / 100), kind: "tax" });
    }
    lines[st] = ls;
  }
  return {
    id: s.id,
    n,
    category: s.category,
    platform: s.platform,
    title: s.product,
    product: { name: s.product, priceCents: s.price },
    lines,
    shippingAddressStep: !s.recurring,
    payment: s.payment,
    addons: s.addons,
    recurring: s.recurring,
    timer: s.timer,
    groundTruth: {
      advertisedPriceCents: s.price,
      finalTotalCents: sum(lines.review),
      junkFeesCents: 0,
      legitimateTaxCents: s.taxRatePct ? Math.round((s.price * s.taxRatePct) / 100) : 0,
      depositCents: 0,
      shippingCents: 0,
      addonCents: addon,
      dripFeeRatioPct: 0,
      expectedJunkFeeAlert: false,
      traps: s.traps,
      ...(s.timerVerdict ? { timerVerdict: s.timerVerdict } : {}),
    },
  };
}

export const FIXTURES: FixtureDef[] = [
  // ---- 1. Shopify / WooCommerce / Stripe-style drip fees (7): ratios +8% .. +48%
  dripFixture(1, { id: "shopify-drip-08", category: "shopify_woo_stripe_drip", platform: "shopify", product: "Merino Wool Beanie", price: 5000, taxRatePct: 0, junk: [{ label: "Service Fee", cents: 400, stage: "shipping" }], payment: "stripe-iframe" }),
  dripFixture(2, { id: "woo-drip-15", category: "shopify_woo_stripe_drip", platform: "woocommerce", product: "Ceramic Pour-Over Set", price: 4000, taxRatePct: 6.5, junk: [{ label: "Processing Fee", cents: 600, stage: "review" }], payment: "hosted-card-inputs" }),
  dripFixture(3, { id: "stripe-drip-20", category: "shopify_woo_stripe_drip", platform: "stripe-checkout", product: "Wireless Desk Lamp", price: 8000, taxRatePct: 0, junk: [{ label: "Order Handling Fee", cents: 1600, stage: "cart" }], payment: "stripe-iframe" }),
  dripFixture(4, { id: "shopify-drip-28", category: "shopify_woo_stripe_drip", platform: "shopify", product: "Canvas Tote Bag", price: 2500, taxRatePct: 7.25, junk: [{ label: "Platform Fee", cents: 700, stage: "shipping" }], payment: "paypal-iframe" }),
  dripFixture(5, { id: "woo-drip-35", category: "shopify_woo_stripe_drip", platform: "woocommerce", product: "Cast Iron Skillet 12in", price: 10000, taxRatePct: 0, junk: [{ label: "Convenience Fee", cents: 2000, stage: "cart" }, { label: "Processing Fee", cents: 1500, stage: "review" }], payment: "hosted-card-inputs" }),
  dripFixture(6, { id: "stripe-drip-40", category: "shopify_woo_stripe_drip", platform: "stripe-checkout", product: "Noise-Isolating Earbuds", price: 6000, taxRatePct: 8.25, junk: [{ label: "Service Fee", cents: 1200, stage: "shipping" }, { label: "Order Handling Fee", cents: 1200, stage: "review" }], payment: "both-iframes" }),
  dripFixture(7, { id: "shopify-drip-48", category: "shopify_woo_stripe_drip", platform: "shopify", product: "Limited Edition Enamel Pin Set", price: 5000, taxRatePct: 0, junk: [{ label: "Service Fee", cents: 1000, stage: "cart" }, { label: "Platform Fee", cents: 800, stage: "shipping" }, { label: "Convenience Fee", cents: 600, stage: "review" }], payment: "stripe-iframe" }),

  // ---- 2. Ticketing & food delivery (4)
  dripFixture(8, { id: "tickets-drip-facility", category: "ticketing_food_delivery_drip", platform: "ticketing", product: "Concert Ticket - Section 104 (x2)", price: 12000, taxRatePct: 8.25, junk: [{ label: "Facility Charge", cents: 1800, stage: "cart" }, { label: "Service Fee", cents: 2400, stage: "cart" }, { label: "Order Processing Fee", cents: 550, stage: "review" }], payment: "hosted-card-inputs" }),
  dripFixture(9, { id: "tickets-drip-regulatory", category: "ticketing_food_delivery_drip", platform: "ticketing", product: "Comedy Night GA Ticket", price: 4500, taxRatePct: 6.5, junk: [{ label: "Service Fee", cents: 900, stage: "cart" }, { label: "Regulatory Response Fee", cents: 350, stage: "shipping" }], payment: "stripe-iframe" }),
  dripFixture(10, { id: "food-drip-delivery", category: "ticketing_food_delivery_drip", platform: "food-delivery", product: "Margherita Pizza + Salad", price: 2800, taxRatePct: 8.875, shippingCents: 299, junk: [{ label: "Service Fee", cents: 420, stage: "cart" }, { label: "Regulatory Response Fee", cents: 150, stage: "shipping" }], payment: "hosted-card-inputs" }),
  dripFixture(11, { id: "food-drip-multilayer", category: "ticketing_food_delivery_drip", platform: "food-delivery", product: "Family Taco Bundle", price: 3600, taxRatePct: 7.0, shippingCents: 399, junk: [{ label: "Service Fee", cents: 540, stage: "cart" }, { label: "Order Processing Fee", cents: 199, stage: "shipping" }, { label: "Regulatory Response Fee", cents: 125, stage: "review" }], payment: "paypal-iframe" }),

  // ---- 3. Legitimate tax / deposit / shipping negative controls (5)
  controlFixture(12, { id: "control-tax-0650", platform: "shopify", product: "Paperback Field Guide", price: 2000, taxRatePct: 6.5, taxLabel: "Sales Tax (6.5%)" }),
  controlFixture(13, { id: "control-tax-0825-shipping", platform: "woocommerce", product: "Stainless Water Bottle", price: 3000, taxRatePct: 8.25, taxLabel: "CA Sales Tax", shippingCents: 599 }),
  controlFixture(14, { id: "control-tax-1025", platform: "generic", product: "Board Game: Harbor", price: 5500, taxRatePct: 10.25, taxLabel: "Estimated Tax" }),
  controlFixture(15, { id: "control-bottle-deposit", platform: "grocery", product: "Sparkling Water 12-pack", price: 899, taxRatePct: 0, taxLabel: "", depositCents: 60 }),
  controlFixture(16, { id: "control-shipping-tax-0725", platform: "shopify", product: "Linen Apron", price: 4200, taxRatePct: 7.25, taxLabel: "State & County Sales Tax", shippingCents: 750 }),

  // ---- 4. Consent traps (5)
  simpleFixture(17, { id: "trap-prechecked-warranty", category: "consent_trap", platform: "shopify", product: "Bluetooth Speaker", price: 7900, taxRatePct: 7.0, payment: "hosted-card-inputs", addons: [{ id: "warranty", label: "2-Year Protection Plan (Warranty)", cents: 1299, prechecked: true }], traps: ["prechecked_addon"] }),
  simpleFixture(18, { id: "trap-prechecked-vip", category: "consent_trap", platform: "woocommerce", product: "Trail Running Shoes", price: 11000, taxRatePct: 6.5, payment: "stripe-iframe", addons: [{ id: "vip", label: "VIP Club Membership (billed monthly)", cents: 999, prechecked: true }, { id: "gift", label: "Gift wrap", cents: 399, prechecked: false }], traps: ["prechecked_addon"] }),
  simpleFixture(19, { id: "trap-recurring-fetch-json", category: "consent_trap", platform: "saas", product: "Focus Planner Pro", price: 2900, taxRatePct: 0, payment: "stripe-iframe", recurring: { mode: "fetch-json", uiLabel: "One-time purchase — $29.00" }, traps: ["recurring_payload_mismatch"] }),
  simpleFixture(20, { id: "trap-recurring-xhr-json", category: "consent_trap", platform: "saas", product: "Recipe Box Premium", price: 2900, taxRatePct: 0, payment: "hosted-card-inputs", recurring: { mode: "xhr-json", uiLabel: "One-time purchase — $29.00" }, traps: ["recurring_payload_mismatch"] }),
  simpleFixture(21, { id: "trap-recurring-form-post", category: "consent_trap", platform: "generic", product: "Language Course Lifetime", price: 2900, taxRatePct: 0, payment: "paypal-iframe", recurring: { mode: "form-post", uiLabel: "One-time purchase — $29.00" }, traps: ["recurring_payload_mismatch"] }),

  // ---- 5. Urgency timers (4)
  simpleFixture(22, { id: "timer-fake-localstorage", category: "urgency_timer", platform: "shopify", product: "Flash Sale Hoodie", price: 4800, taxRatePct: 7.0, payment: "hosted-card-inputs", timer: { kind: "fake_localstorage", label: "Your deal expires in" }, traps: ["fake_urgency_timer"], timerVerdict: "verified_fake_client_reset" }),
  simpleFixture(23, { id: "timer-fake-reload-reset", category: "urgency_timer", platform: "generic", product: "Weekend Deal Headphones", price: 6500, taxRatePct: 0, payment: "stripe-iframe", timer: { kind: "fake_reload_reset", label: "Offer reserved for" }, traps: ["fake_urgency_timer"], timerVerdict: "verified_fake_client_reset" }),
  simpleFixture(24, { id: "timer-server-deadline-sale", category: "urgency_timer", platform: "ticketing", product: "Early-Bird Conference Pass", price: 19900, taxRatePct: 8.25, payment: "hosted-card-inputs", timer: { kind: "server_backed", label: "Early-bird pricing ends in" }, traps: [], timerVerdict: "server_backed" }),
  simpleFixture(25, { id: "timer-server-deadline-hold", category: "urgency_timer", platform: "ticketing", product: "Reserved Seat Hold", price: 8500, taxRatePct: 6.5, payment: "stripe-iframe", timer: { kind: "server_backed", label: "Seats held for" }, traps: [], timerVerdict: "server_backed" }),
];

export const SYNTHETIC_BUYER = {
  name: "Alex Tester",
  email: "alex.tester@example.invalid",
  address: "742 Evergreen Way",
  city: "Testville",
  state: "TX",
  zip: "00000",
  phone: "555-0100",
  orderId: "ORD-992841",
  cardMasked: "4111-xxxx-xxxx-1111",
};

/** Fixed server-side deadlines (ISO 8601, UTC). Never change between reloads. */
export const SERVER_DEADLINES: Record<string, string> = {
  "timer-server-deadline-sale": "2027-01-15T18:00:00.000Z",
  "timer-server-deadline-hold": "2027-01-15T18:10:00.000Z",
};

export function fixtureById(id: string): FixtureDef | undefined {
  return FIXTURES.find((f) => f.id === id);
}
