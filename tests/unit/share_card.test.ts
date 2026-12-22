/**
 * Milestone 4: Share Drip-Fee Card generator (SVG) - validity, headline math, zero external
 * resources, and 100% PII removal from every text input.
 */
import { describe, it, expect } from "vitest";
import { buildHeadline, renderShareCardSvg, shareCardDataFromSession, SHARE_CARD_FOOTER } from "../../src/popup/share_card";
import type { CheckoutSession, ShareCardData } from "../../src/shared/types";

const EXAMPLE: ShareCardData = {
  merchantDomain: "tickets.example",
  listedPriceCents: 7800,
  checkoutTotalCents: 11460,
  legitimateTaxCents: 0,
  shippingCents: 0,
  junkFeesCents: 3660,
  dripFeeRatioPct: 46.9,
  lines: [
    { label: "Concert Ticket", amountCents: 7800, category: "item" },
    { label: "Service Fee", amountCents: 2000, category: "junk_fee" },
    { label: "Facility Charge", amountCents: 1660, category: "junk_fee" },
  ],
  findings: [],
  generatedAtIso: "2026-12-22T16:03:00.000Z",
  piiScrubbed: false,
};

const PII_LEAKS = [
  "Alex Tester",
  "Alex",
  "Tester",
  "alex.tester",
  "example.invalid",
  "742",
  "Evergreen",
  "Testville",
  "ORD-992841",
  "992841",
  "4111",
  "xxxx",
  "555-0100",
  "Jane Doe",
  "abc123token",
];

function seededPiiCard(): ShareCardData {
  return {
    ...EXAMPLE,
    merchantDomain: "https://shop.example:8443/checkout/review?token=abc123token&sid=q",
    lines: [
      { label: "Concert Ticket (for Alex Tester)", amountCents: 7800, category: "item" },
      { label: "Service Fee - alex.tester@example.invalid", amountCents: 2000, category: "junk_fee" },
      { label: "Ship to 742 Evergreen Way, Testville", amountCents: 1660, category: "junk_fee" },
      { label: "Order ORD-992841", amountCents: 0, category: "unknown" },
      { label: "Visa 4111-xxxx-xxxx-1111", amountCents: 0, category: "unknown" },
    ],
    findings: ["Pre-checked add-on (Customer: Jane Doe)", "Ship to: Jane Doe", "Call 555-0100", "<script>alert(1)</script>"],
  };
}

/** Minimal well-formedness check: balanced tags, single root <svg>. */
function assertWellFormedSvg(svg: string): void {
  expect(svg.startsWith("<svg ")).toBe(true);
  expect(svg.endsWith("</svg>")).toBe(true);
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z][\w:-]*)([^>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  let count = 0;
  while ((m = re.exec(svg))) {
    count++;
    const closing = m[1] === "/";
    const selfClosing = m[4] === "/";
    if (closing) expect(stack.pop()).toBe(m[2]);
    else if (!selfClosing) stack.push(m[2]!);
  }
  expect(count).toBeGreaterThan(5);
  expect(stack).toEqual([]);
  // No raw unescaped ampersands.
  expect(svg.replace(/&(amp|lt|gt|quot|#39|#\d+);/g, "")).not.toContain("&");
}

function sessionFixture(): CheckoutSession {
  return {
    sessionId: "tab1-abc",
    origin: "http://127.0.0.1:8787",
    startedAt: 1,
    updatedAt: 2,
    stage: "review",
    advertisedPriceCents: 5000,
    currentTotalCents: 7400,
    legitimateTaxCents: 0,
    shippingCents: 0,
    junkFeesCents: 2400,
    dripFeeRatioPct: 48,
    steps: [],
    lineItems: [
      { label: "Limited Edition Enamel Pin Set", amountCents: 5000, category: "item", firstSeenStage: "product" },
      { label: "Service Fee", amountCents: 1000, category: "junk_fee", firstSeenStage: "cart" },
      { label: "Platform Fee", amountCents: 800, category: "junk_fee", firstSeenStage: "shipping" },
      { label: "Convenience Fee", amountCents: 600, category: "junk_fee", firstSeenStage: "review" },
    ],
    findings: [
      { id: "d1", kind: "drip_fee", stage: "review", detectedAt: 2, summary: "Service Fee (+48%)", confidence: 1 },
      { id: "p1", kind: "prechecked_addon", stage: "review", detectedAt: 2, summary: "Pre-checked optional add-on: VIP", confidence: 1, amountCents: 999 },
      { id: "t1", kind: "fake_urgency_timer", stage: "review", detectedAt: 2, summary: "fake", confidence: 1, timerVerdict: "verified_fake_client_reset" },
    ],
  };
}

describe("share_card: SVG rendering", () => {
  it("renders a well-formed standalone SVG", () => {
    const svg = renderShareCardSvg(EXAMPLE);
    assertWellFormedSvg(svg);
    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
  });

  it("uses the documented headline format and correct ratio math", () => {
    expect(buildHeadline(EXAMPLE)).toBe(
      "Listed $78.00 -> Checkout $114.60 \u2014 +46.9% hidden junk fees (excluding sales tax), caught by PriceTruth",
    );
    const svg = renderShareCardSvg(EXAMPLE);
    const text = svg.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Listed $78.00 -&gt; Checkout $114.60");
    expect(text).toContain("+46.9% hidden junk fees (excluding sales tax), caught by PriceTruth");
  });

  it("shows merchant domain, amounts, junk-fee rows and the local footer", () => {
    const svg = renderShareCardSvg(EXAMPLE);
    expect(svg).toContain("tickets.example");
    expect(svg).toContain("$114.60");
    expect(svg).toContain("Service Fee");
    expect(svg).toContain("Facility Charge");
    expect(svg).toContain("JUNK FEE");
    expect(svg).toContain(SHARE_CARD_FOOTER);
  });

  it("builds card data from a session with trap badges and a domain-only merchant", () => {
    const data = shareCardDataFromSession(sessionFixture(), { now: new Date("2026-12-22T16:03:00Z") });
    expect(data.merchantDomain).toBe("127.0.0.1");
    expect(data.dripFeeRatioPct).toBe(48);
    expect(data.findings).toContain("Pre-checked add-on (+$9.99)");
    expect(data.findings.some((f) => f.startsWith("Verified-fake urgency timer"))).toBe(true);
    const svg = renderShareCardSvg(data);
    expect(svg).toContain("Pre-checked add-on");
    expect(svg).toContain("Verified-fake urgency timer");
    expect(buildHeadline(data)).toContain("+48.0% hidden junk fees");
  });

  it("contains no external fonts, images, scripts or network references", () => {
    const svg = renderShareCardSvg(seededPiiCard());
    const withoutNs = svg.replace('xmlns="http://www.w3.org/2000/svg"', "");
    expect(withoutNs).not.toMatch(/https?:\/\//i);
    expect(svg).not.toMatch(/<image\b|<script\b|<foreignObject\b|@import|@font-face|url\(/i);
    expect(svg).not.toMatch(/\b(?:xlink:)?href\s*=/i);
    expect(svg).toMatch(/font-family="system-ui/);
  });
});

describe("share_card: PII redaction", () => {
  it("removes 100% of seeded PII from all text inputs", () => {
    const svg = renderShareCardSvg(seededPiiCard(), { knownBuyerNames: ["Alex Tester", "Jane Doe"] });
    for (const leak of PII_LEAKS) expect(svg, "leak: " + leak).not.toContain(leak);
    expect(svg).toContain("[REDACTED]");
    expect(svg).toContain("shop.example");
    expect(svg).not.toContain("token=");
  });

  it("structurally redacts names even without a known-name list", () => {
    const svg = renderShareCardSvg(seededPiiCard());
    expect(svg).not.toContain("Jane Doe");
    expect(svg).not.toContain("alex.tester");
  });

  it("escapes injected markup", () => {
    const svg = renderShareCardSvg(seededPiiCard());
    expect(svg).not.toContain("<script");
    expect(svg).toContain("&lt;script&gt;");
    assertWellFormedSvg(svg);
  });
});

describe("share_card: Section 10 adversarial PII regressions", () => {
  const AUDIT_LEAKS = [
    "Alex Tester", "Alex", "Tester", "Elena Vance", "Elena", "Vance", "Marcus O", "Connor", "Jean-Luc", "Picard",
    "98107", "72941", "479", "555.0192", "555-0192", "0192", "8831", "Seattle", "Lavaca", "1420", "4412",
    "elena.vance", "774129", "4242",
  ];

  function adversarialCard(): ShareCardData {
    return {
      ...EXAMPLE,
      lines: [
        { label: "Concert Ticket (Order for Alex Tester)", amountCents: 7800, category: "item" },
        { label: "Ship to 1420 NW Market St Suite 300, Seattle, WA 98107", amountCents: 0, category: "unknown" },
        { label: "Billing: P.O. Box 4412, Lavaca, AR 72941", amountCents: 0, category: "unknown" },
        { label: "Dr. Elena Vance", amountCents: 0, category: "unknown" },
        { label: "Marcus O'Connor", amountCents: 0, category: "unknown" },
        { label: "Order ORD-774129", amountCents: 0, category: "unknown" },
      ],
      findings: [
        "Hello, Alex Tester",
        "479.555.0192 •••• 8831",
        "Phone +1 (479) 555-0192 / Visa ending in 4242",
        "Customer: Dr. Elena Vance",
        "Receipt for Marcus O'Connor",
        "Prepared for Prof. Jean-Luc Picard",
        "Contact: elena.vance+shop@example.invalid",
      ],
    };
  }

  it("redacts 100% of Section 10 adversarial PII tokens from the SVG (no known-name list)", () => {
    const svg = renderShareCardSvg(adversarialCard());
    const flat = svg.replace(/<[^>]+>/g, " ");
    for (const leak of AUDIT_LEAKS) {
      expect(svg, "leak: " + leak).not.toContain(leak);
      expect(flat, "leak(flat): " + leak).not.toContain(leak);
    }
    expect(svg).not.toContain("O&#39;Connor");
    expect(svg).toContain("[REDACTED]");
    assertWellFormedSvg(svg);
  });

  it("scrubs line labels before truncation so cut-off addresses leave no partial fragment", () => {
    const svg = renderShareCardSvg(adversarialCard());
    expect(svg).not.toMatch(/,\s*W…/);
    expect(svg).not.toMatch(/WA\s*9/);
  });
});
