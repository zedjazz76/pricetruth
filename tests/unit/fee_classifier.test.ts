/**
 * Milestone 2 - deterministic tax vs. shipping vs. junk-fee classifier.
 * Acceptance: 100% pass on the labelled corpus and <5% misclassification overall,
 * with the disguised "regulatory" merchant fees classified as junk (never as tax).
 */
import { describe, it, expect } from "vitest";
import { classifyLineItem, classifyLabel, parseMoneyToCents, isJunkCategory, TAXONOMY } from "../../src/shared/fee_classifier.ts";
import type { FeeCategory } from "../../src/shared/types.ts";

type Expect = FeeCategory | FeeCategory[];

const CORPUS: { label: string; expect: Expect; group: string }[] = [
  // --- statutory / legitimate taxes
  { label: "Sales Tax", expect: "statutory_tax", group: "tax" },
  { label: "Estimated Tax", expect: "statutory_tax", group: "tax" },
  { label: "Sales Tax (6.5%)", expect: "statutory_tax", group: "tax" },
  { label: "CA Sales Tax", expect: "statutory_tax", group: "tax" },
  { label: "NY Sales Tax", expect: "statutory_tax", group: "tax" },
  { label: "TX Sales Tax", expect: "statutory_tax", group: "tax" },
  { label: "State Sales Tax", expect: "statutory_tax", group: "tax" },
  { label: "State & County Sales Tax", expect: "statutory_tax", group: "tax" },
  { label: "Local Tax", expect: "statutory_tax", group: "tax" },
  { label: "City Tax", expect: "statutory_tax", group: "tax" },
  { label: "County Tax", expect: "statutory_tax", group: "tax" },
  { label: "Taxes", expect: "statutory_tax", group: "tax" },
  { label: "Tax", expect: "statutory_tax", group: "tax" },
  { label: "Estimated taxes", expect: "statutory_tax", group: "tax" },
  { label: "VAT", expect: "statutory_tax", group: "tax" },
  { label: "VAT 20%", expect: "statutory_tax", group: "tax" },
  { label: "VAT (20%)", expect: "statutory_tax", group: "tax" },
  { label: "Includes VAT", expect: "statutory_tax", group: "tax" },
  { label: "GST", expect: "statutory_tax", group: "tax" },
  { label: "GST/HST", expect: "statutory_tax", group: "tax" },
  { label: "HST 13%", expect: "statutory_tax", group: "tax" },
  { label: "PST", expect: "statutory_tax", group: "tax" },
  { label: "City Occupancy Tax", expect: "statutory_tax", group: "tax" },
  { label: "Hotel Occupancy Tax", expect: "statutory_tax", group: "tax" },
  { label: "Lodging Tax", expect: "statutory_tax", group: "tax" },
  { label: "Hotel Tax", expect: "statutory_tax", group: "tax" },
  { label: "E911 Fee", expect: "statutory_tax", group: "tax" },
  { label: "911 Emergency Service Fee", expect: "statutory_tax", group: "tax" },
  { label: "Statutory Municipal Tax", expect: "statutory_tax", group: "tax" },
  { label: "Tourism Tax", expect: "statutory_tax", group: "tax" },
  { label: "Resort Tax", expect: "statutory_tax", group: "tax" },
  // --- statutory deposits
  { label: "Bottle Deposit", expect: "statutory_deposit", group: "deposit" },
  { label: "Bottle Deposit (CRV)", expect: "statutory_deposit", group: "deposit" },
  { label: "CRV", expect: "statutory_deposit", group: "deposit" },
  { label: "California Redemption Value (CRV)", expect: "statutory_deposit", group: "deposit" },
  { label: "Container Deposit", expect: "statutory_deposit", group: "deposit" },
  { label: "Bottle Bill Deposit", expect: "statutory_deposit", group: "deposit" },
  // --- shipping / delivery (disclosed)
  { label: "Shipping", expect: "shipping", group: "shipping" },
  { label: "Standard Shipping", expect: "shipping", group: "shipping" },
  { label: "Ground Shipping", expect: "shipping", group: "shipping" },
  { label: "Express Shipping", expect: "shipping", group: "shipping" },
  { label: "Shipping & Handling", expect: "shipping", group: "shipping" },
  { label: "Delivery", expect: "shipping", group: "shipping" },
  { label: "Delivery Fee", expect: "shipping", group: "shipping" },
  { label: "Standard Delivery", expect: "shipping", group: "shipping" },
  { label: "Postage", expect: "shipping", group: "shipping" },
  { label: "Free Shipping", expect: "shipping", group: "shipping" },
  // --- junk drip fees
  { label: "Service Fee", expect: "junk_fee", group: "junk" },
  { label: "Processing Fee", expect: "junk_fee", group: "junk" },
  { label: "Order Processing Fee", expect: "junk_fee", group: "junk" },
  { label: "Payment Processing Fee", expect: "junk_fee", group: "junk" },
  { label: "Facility Charge", expect: "junk_fee", group: "junk" },
  { label: "Facility Fee", expect: "junk_fee", group: "junk" },
  { label: "Convenience Fee", expect: "junk_fee", group: "junk" },
  { label: "Order Handling Fee", expect: "junk_fee", group: "junk" },
  { label: "Handling Fee", expect: "junk_fee", group: "junk" },
  { label: "Service & Handling Fee", expect: "junk_fee", group: "junk" },
  { label: "Service and Handling Fee", expect: "junk_fee", group: "junk" },
  { label: "Platform Fee", expect: "junk_fee", group: "junk" },
  { label: "Platform Delivery Surcharge", expect: "junk_fee", group: "junk" },
  { label: "Marketplace Fee", expect: "junk_fee", group: "junk" },
  { label: "Regulatory Recovery Fee", expect: "junk_fee", group: "junk" },
  { label: "Regulatory Response Fee", expect: "junk_fee", group: "junk" },
  { label: "Regulatory Compliance Fee", expect: "junk_fee", group: "junk" },
  { label: "Admin Fee", expect: "junk_fee", group: "junk" },
  { label: "Administrative Fee", expect: "junk_fee", group: "junk" },
  { label: "Venue Fee", expect: "junk_fee", group: "junk" },
  { label: "Checkout Fee", expect: "junk_fee", group: "junk" },
  { label: "Technology Fee", expect: "junk_fee", group: "junk" },
  { label: "Fulfilment Surcharge", expect: "junk_fee", group: "junk" },
  { label: "Fulfillment Fee", expect: "junk_fee", group: "junk" },
  { label: "Small Order Fee", expect: "junk_fee", group: "junk" },
  { label: "Ticketing Fee", expect: "junk_fee", group: "junk" },
  { label: "Resort Fee", expect: "junk_fee", group: "junk" },
  { label: "Fuel Surcharge", expect: "junk_fee", group: "junk" },
  { label: "Delivery Surcharge", expect: "junk_fee", group: "junk" },
  // --- summary rows / items / discounts
  { label: "Subtotal", expect: "subtotal", group: "summary" },
  { label: "Sub-total", expect: "subtotal", group: "summary" },
  { label: "Item subtotal", expect: "subtotal", group: "summary" },
  { label: "Total", expect: "total", group: "summary" },
  { label: "Order Total", expect: "total", group: "summary" },
  { label: "Grand Total", expect: "total", group: "summary" },
  { label: "Estimated Total", expect: "total", group: "summary" },
  { label: "Discount", expect: "discount", group: "discount" },
  { label: "Promo code SAVE10", expect: "discount", group: "discount" },
  { label: "Coupon", expect: "discount", group: "discount" },
  { label: "Protection Plan", expect: "addon", group: "addon" },
  { label: "VIP Club Membership", expect: "addon", group: "addon" },
  { label: "Shipping Insurance", expect: "addon", group: "addon" },
];

function matches(actual: FeeCategory, expected: Expect): boolean {
  return Array.isArray(expected) ? expected.includes(actual) : actual === expected;
}

describe("fee taxonomy rules file", () => {
  it("is complete: has version, categories and precedence", () => {
    expect(TAXONOMY.version).toBeGreaterThanOrEqual(2);
    for (const c of ["junk_fee", "statutory_deposit", "statutory_tax", "shipping", "discount", "subtotal", "total", "addon"]) {
      expect(Object.keys(TAXONOMY.categories)).toContain(c);
    }
    expect(TAXONOMY.precedence[0]).toBe("junk_fee_disguised");
  });
});

describe("classifyLabel - labelled corpus", () => {
  for (const c of CORPUS) {
    it(`classifies "${c.label}" as ${Array.isArray(c.expect) ? c.expect.join("|") : c.expect}`, () => {
      expect(matches(classifyLabel(c.label), c.expect)).toBe(true);
    });
  }

  it("misclassification rate across the corpus is < 5%", () => {
    const wrong = CORPUS.filter((c) => !matches(classifyLabel(c.label), c.expect));
    const rate = wrong.length / CORPUS.length;
    console.log(`[fee_classifier] corpus=${CORPUS.length} wrong=${wrong.length} rate=${(rate * 100).toFixed(2)}% ${wrong.map((w) => w.label).join(", ")}`);
    expect(rate).toBeLessThan(0.05);
  });
});

describe("tricky disguised junk vs legitimate tax", () => {
  it("'Regulatory Recovery Fee' / 'Regulatory Response Fee' are JUNK (merchant fee disguised as government)", () => {
    for (const l of ["Regulatory Recovery Fee", "Regulatory Response Fee", "REGULATORY RECOVERY FEE", "regulatory  response   fee"]) {
      const r = classifyLineItem(l, 350);
      expect(r.category).toBe("junk_fee");
      expect(r.junk).toBe(true);
    }
  });

  it("'Estimated Tax', 'CA Sales Tax', 'VAT 20%', 'City Occupancy Tax', 'Bottle Deposit' are LEGITIMATE", () => {
    for (const l of ["Estimated Tax", "CA Sales Tax", "VAT 20%", "City Occupancy Tax"]) {
      const r = classifyLineItem(l, 200);
      expect(r.category).toBe("statutory_tax");
      expect(r.junk).toBe(false);
    }
    const d = classifyLineItem("Bottle Deposit", 60);
    expect(d.category).toBe("statutory_deposit");
    expect(d.junk).toBe(false);
  });

  it("disguised shipping-sounding junk is junk, disclosed shipping is shipping", () => {
    expect(classifyLabel("Platform Delivery Surcharge")).toBe("junk_fee");
    expect(classifyLabel("Service & Handling Fee")).toBe("junk_fee");
    expect(classifyLabel("Order Handling Fee")).toBe("junk_fee");
    expect(classifyLabel("Standard Shipping")).toBe("shipping");
    expect(classifyLabel("Shipping & Handling")).toBe("shipping");
  });

  it("is case / whitespace / punctuation insensitive", () => {
    expect(classifyLabel("  service   FEE: ")).toBe("junk_fee");
    expect(classifyLabel("sales-tax")).toBe("statutory_tax");
  });

  it("never classifies subtotal/total rows as fees", () => {
    expect(isJunkCategory(classifyLabel("Subtotal"))).toBe(false);
    expect(isJunkCategory(classifyLabel("Total"))).toBe(false);
    expect(classifyLabel("Total")).toBe("total");
  });

  it("unknown product names fall back to item when hinted, else unknown", () => {
    expect(classifyLineItem("Ceramic Pour-Over Set", 4000, { kindHint: "item" }).category).toBe("item");
    expect(classifyLineItem("Ceramic Pour-Over Set", 4000).category).toBe("unknown");
    expect(classifyLineItem("Mystery line", 100).category).toBe("unknown");
  });

  it("records the rule that produced the classification", () => {
    expect(classifyLineItem("Regulatory Recovery Fee", 100).classifiedBy).toMatch(/regulatory/);
  });
});

describe("parseMoneyToCents", () => {
  const cases: [string, number | null][] = [
    ["$48.60", 4860],
    ["$1,234.56", 123456],
    ["USD 12.00", 1200],
    ["12", 1200],
    ["12.5", 1250],
    ["-$5.00", -500],
    ["\u2212$5.00", -500],
    ["($5.00)", -500],
    ["\u20ac9,99", 999],
    ["1.234,56 \u20ac", 123456],
    ["Free", 0],
    ["FREE", 0],
    ["", null],
    ["Calculated at checkout", null],
    ["49.99", 4999],
  ];
  for (const [input, expected] of cases) {
    it(`parses ${JSON.stringify(input)} -> ${expected}`, () => {
      expect(parseMoneyToCents(input)).toBe(expected);
    });
  }
});


describe("fee_classifier: Section 10 adversarial labels (23)", () => {
  const LEGIT: { label: string; expect: FeeCategory }[] = [
    { label: "Estimated Tax", expect: "statutory_tax" },
    { label: "CA Sales Tax", expect: "statutory_tax" },
    { label: "VAT 20%", expect: "statutory_tax" },
    { label: "City Occupancy Tax", expect: "statutory_tax" },
    { label: "GST / HST", expect: "statutory_tax" },
    { label: "County Local Sales Tax", expect: "statutory_tax" },
    { label: "WA Retail Sales Tax", expect: "statutory_tax" },
    { label: "OR Bottle Deposit", expect: "statutory_deposit" },
    { label: "Tourism Assessment Tax", expect: "statutory_tax" },
    { label: "Transient Occupancy Tax (TOT)", expect: "statutory_tax" },
    { label: "State Excise Tax", expect: "statutory_tax" },
    { label: "Municipal Lodging Tax", expect: "statutory_tax" },
    { label: "Standard Ground Shipping", expect: "shipping" },
  ];
  const JUNK = [
    "Regulatory Recovery Fee",
    "Service & Handling Fee",
    "Cost Recovery Surcharge",
    "Marketplace Trust & Safety Fee",
    "Checkout Convenience Charge",
    "Order Fulfillment Surcharge",
    "Platform Access Fee",
    "Venue Facility Charge",
    "Merchant Processing Recovery",
    "Administrative Cost Recovery",
    // additional disguised recovery variants named in the remediation brief
    "Processing Recovery",
    "Regulatory Recovery",
    "Cost Recovery",
    "Merchant Recovery Surcharge",
  ];

  for (const c of LEGIT) {
    it("audit legit " + JSON.stringify(c.label) + " is " + c.expect + " (never junk)", () => {
      const r = classifyLineItem(c.label);
      expect(r.category, r.classifiedBy).toBe(c.expect);
      expect(r.junk).toBe(false);
    });
  }
  for (const label of JUNK) {
    it("audit junk " + JSON.stringify(label) + " is junk_fee", () => {
      const r = classifyLineItem(label);
      expect(r.category, r.classifiedBy).toBe("junk_fee");
      expect(r.junk).toBe(true);
    });
  }

  it("audit: 0% misclassification across the 23 adversarial labels (strictly < 5%) and 0 tax false alarms", () => {
    const wrong: string[] = [];
    for (const c of LEGIT) {
      const r = classifyLineItem(c.label);
      if (r.category !== c.expect || r.junk) wrong.push(c.label);
    }
    for (const label of JUNK.slice(0, 10)) {
      const r = classifyLineItem(label);
      if (r.category !== "junk_fee" || !r.junk) wrong.push(label);
    }
    expect(LEGIT.length + 10).toBe(23);
    expect(wrong).toEqual([]);
    expect(wrong.length / 23).toBeLessThan(0.05);
  });
});
