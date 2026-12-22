/**
 * Milestone 4: strict deterministic PII scrubber.
 * Seeded synthetic buyer data (PoC plan §5) + adversarial PII strings must be 100% redacted,
 * while checkout pricing vocabulary must survive untouched.
 */
import { describe, it, expect } from "vitest";
import { scrubPiiText, scrubPiiObject, scrubPiiTextDetailed, escapeXml, domainOnly, discoverBuyerNames } from "../../src/shared/pii_scrubber";

const KNOWN = { knownBuyerNames: ["Alex Tester"], escapeHtml: false };
const PLAIN = { escapeHtml: false };

interface Case {
  category: string;
  input: string;
  /** Substrings that must NOT survive scrubbing. */
  leaks: string[];
  known?: boolean;
}

const SEEDED: Case[] = [
  { category: "name", input: "Alex Tester", leaks: ["Alex", "Tester"], known: true },
  { category: "email", input: "Contact: alex.tester@example.invalid", leaks: ["alex.tester", "example.invalid", "@"], known: true },
  { category: "address", input: "742 Evergreen Way", leaks: ["742", "Evergreen"] },
  { category: "order_id", input: "Order ORD-992841", leaks: ["992841", "ORD-"] },
  { category: "card", input: "Card 4111-xxxx-xxxx-1111", leaks: ["4111", "1111", "xxxx"] },
  { category: "phone", input: "Phone 555-0100", leaks: ["555-0100", "0100"] },
];

const ADVERSARIAL: Case[] = [
  { category: "email", input: "Alex+shop.tag@mail.shop.example.invalid", leaks: ["Alex", "shop.tag", "example"] },
  { category: "email", input: "alex.tester [at] example [dot] invalid", leaks: ["alex.tester", "example"] },
  { category: "email", input: "JANE.DOE@SUB.DOMAIN.EXAMPLE.COM", leaks: ["JANE", "DOMAIN"] },
  { category: "address", input: "1234 Oak Ave Apt 5B", leaks: ["1234", "Oak", "5B"] },
  { category: "address", input: "P.O. Box 1234", leaks: ["1234"] },
  { category: "address", input: "PO Box 77", leaks: ["77"] },
  { category: "address", input: "1600 Pennsylvania Avenue", leaks: ["1600", "Pennsylvania"] },
  { category: "address", input: "88 Martin Luther King Blvd, Suite 200", leaks: ["Martin", "Suite 200"] },
  { category: "address", input: "Testville, TX 00000", leaks: ["Testville", "00000"] },
  { category: "address", input: "Springfield, IL 62704-1234", leaks: ["Springfield", "62704"] },
  { category: "address", input: "ZIP: 90210-1234", leaks: ["90210"] },
  { category: "phone", input: "(479) 555-0134", leaks: ["479", "0134"] },
  { category: "phone", input: "+44 20 7946 0958", leaks: ["7946", "0958"] },
  { category: "phone", input: "479.555.0134", leaks: ["0134"] },
  { category: "phone", input: "+1 479 555 0134", leaks: ["0134"] },
  { category: "order_id", input: "ORDER #12345", leaks: ["12345"] },
  { category: "order_id", input: "INV-2026-8812", leaks: ["8812"] },
  { category: "order_id", input: "Confirmation: ABC-99123", leaks: ["99123", "ABC-"] },
  { category: "order_id", input: "Invoice No. 2026-0042", leaks: ["0042"] },
  { category: "order_id", input: "Tracking number 1Z999AA10123456784", leaks: ["1Z999AA10123456784"] },
  { category: "order_id", input: "Thanks! Your order #A1B2C3 is confirmed", leaks: ["A1B2C3"] },
  {
    category: "jwt",
    input: "auth eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
    leaks: ["eyJhbGci", "SflKxwRJ"],
  },
  { category: "uuid", input: "cart 550e8400-e29b-41d4-a716-446655440000", leaks: ["550e8400", "446655440000"] },
  { category: "hex_token", input: "csrf a3f5c9d2e1b4f6a7c8d9e0f1", leaks: ["a3f5c9d2e1b4f6a7c8d9e0f1"] },
  { category: "hex_token", input: "deadbeefdeadbeefdeadbeefdeadbeef", leaks: ["deadbeefdeadbeef"] },
  { category: "query_token", input: "https://shop.example/checkout?token=abc123&sid=xyz789&auth=q1w2e3", leaks: ["abc123", "xyz789", "q1w2e3"] },
  { category: "query_token", input: "/pay?session=SeSs10nVaLuE&key=KKK999", leaks: ["SeSs10nVaLuE", "KKK999"] },
  { category: "kv_token", input: "session: 9f8e7d6c5b4a", leaks: ["9f8e7d6c5b4a"] },
  { category: "bearer", input: "Authorization: Bearer abc.def-ghi_123", leaks: ["abc.def-ghi_123"] },
  { category: "card", input: "**** 1111", leaks: ["1111"] },
  { category: "card", input: "ending in 4242", leaks: ["4242"] },
  { category: "card", input: "Visa •••• 1111", leaks: ["1111"] },
  { category: "card", input: "Mastercard ****1111", leaks: ["1111"] },
  { category: "card", input: "4111 1111 1111 1111", leaks: ["4111", "1111"] },
  { category: "card", input: "3782-822463-10005", leaks: ["3782", "10005"] },
  { category: "card", input: "Card number: 4242", leaks: ["4242"] },
  { category: "card", input: "Last four digits 9876", leaks: ["9876"] },
  { category: "name", input: "Bill to: Alex Tester", leaks: ["Alex", "Tester"] },
  { category: "name", input: "Billing address\nShip to: Jane Doe", leaks: ["Jane", "Doe"] },
  { category: "name", input: "Customer: Morgan Lee", leaks: ["Morgan", "Lee"] },
  { category: "name", input: "Name: Priya Patel", leaks: ["Priya", "Patel"] },
  { category: "name", input: "Hello, Sam Rivera!", leaks: ["Sam", "Rivera"] },
  { category: "name", input: "Signed in as Jordan Smith", leaks: ["Jordan", "Smith"] },
  { category: "name", input: "Welcome back, Casey Quinn", leaks: ["Casey", "Quinn"] },
  { category: "name", input: "Cardholder name: TAYLOR REED", leaks: ["TAYLOR", "REED"] },
  { category: "name", input: "Receipt for alex tester (loyalty)", leaks: ["alex", "tester"], known: true },
];

const KEEP = [
  "Service Fee $10.00",
  "Sales Tax 8.25%",
  "Drip-Fee Ratio +46.9%",
  "2026-12-22T16:03:00.000Z",
  "Convenience Fee",
  "Platform Fee",
  "Regulatory Response Fee",
  "Bottle Deposit (CRV)",
  "Order summary",
  "Standard Shipping",
  "127.0.0.1",
  "One-time purchase — $29.00",
  "VIP Club Membership",
  "Limited Edition Enamel Pin Set",
  "Listed $78.00 -> Checkout $114.60 — +46.9% hidden junk fees (excluding sales tax), caught by PriceTruth",
];

function run(c: Case): string {
  return scrubPiiText(c.input, c.known ? KNOWN : PLAIN);
}

describe("pii_scrubber: seeded synthetic buyer PII", () => {
  for (const c of SEEDED) {
    it("redacts seeded " + c.category + ": " + c.input, () => {
      const out = run(c);
      for (const l of c.leaks) expect(out.toLowerCase(), out).not.toContain(l.toLowerCase());
      expect(out).toContain("[REDACTED]");
    });
  }
});

describe("pii_scrubber: adversarial PII", () => {
  for (const c of ADVERSARIAL) {
    it("redacts " + c.category + ": " + JSON.stringify(c.input), () => {
      const out = run(c);
      for (const l of c.leaks) expect(out.toLowerCase(), out).not.toContain(l.toLowerCase());
      expect(out).toContain("[REDACTED]");
    });
  }

  it("redacts a full seeded checkout block with 100% removal", () => {
    const block = [
      "Hello, Alex Tester",
      "Bill to: Alex Tester",
      "alex.tester@example.invalid",
      "742 Evergreen Way",
      "Testville, TX 00000",
      "555-0100",
      "Order ORD-992841",
      "Visa 4111-xxxx-xxxx-1111",
      "https://127.0.0.1/checkout/review?session=abc123xyz&token=zzz999",
    ].join("\n");
    const out = scrubPiiText(block, KNOWN);
    for (const leak of ["Alex", "Tester", "alex.tester", "example.invalid", "742", "Evergreen", "Testville", "00000", "555-0100", "992841", "4111", "1111", "abc123xyz", "zzz999"]) {
      expect(out, out).not.toContain(leak);
    }
  });

  it("reports 100% redaction across all seeded + adversarial cases", () => {
    const all = [...SEEDED, ...ADVERSARIAL];
    const failed = all.filter((c) => {
      const out = run(c).toLowerCase();
      return c.leaks.some((l) => out.includes(l.toLowerCase()));
    });
    expect(failed.map((f) => f.input)).toEqual([]);
    expect(all.length - failed.length).toBe(all.length);
  });
});

describe("pii_scrubber: preserves checkout pricing vocabulary", () => {
  for (const k of KEEP) {
    it("keeps: " + k, () => {
      expect(scrubPiiText(k, { ...KNOWN, escapeHtml: false })).toBe(k);
    });
  }
});

describe("pii_scrubber: escaping, determinism and objects", () => {
  it("XML/HTML-escapes output by default and can be disabled", () => {
    expect(scrubPiiText("<b>Tom & \"Jerry\"</b> 'x'")).toBe("&lt;b&gt;Tom &amp; &quot;Jerry&quot;&lt;/b&gt; &#39;x&#39;");
    expect(scrubPiiText("<b>x</b>", { escapeHtml: false })).toBe("<b>x</b>");
    expect(escapeXml("<a href='x'>&</a>")).toBe("&lt;a href=&#39;x&#39;&gt;&amp;&lt;/a&gt;");
  });

  it("escapes markup injected next to PII", () => {
    const out = scrubPiiText("<img src=x onerror=alert(1)> alex.tester@example.invalid");
    expect(out).not.toContain("<");
    expect(out).not.toContain("alex.tester");
  });

  it("is deterministic", () => {
    const s = "Alex Tester alex.tester@example.invalid ORD-992841";
    expect(scrubPiiText(s, KNOWN)).toBe(scrubPiiText(s, KNOWN));
  });

  it("reports redaction counts and categories", () => {
    const r = scrubPiiTextDetailed("alex.tester@example.invalid 742 Evergreen Way", PLAIN);
    expect(r.redactions).toBeGreaterThanOrEqual(2);
    expect(r.categories).toContain("email");
    expect(r.categories).toContain("address");
  });

  it("deep-scrubs objects and arrays, keeps numbers, preserves sha256", () => {
    const hash = "a".repeat(64);
    const obj = {
      buyer: { name: "Bill to: Jane Doe", email: "jane@example.invalid" },
      lines: ["742 Evergreen Way", "Service Fee"],
      nested: [{ note: "Order ORD-992841", cents: 1234, flag: true, none: null }],
      sha256: hash,
    };
    const out = scrubPiiObject(obj, PLAIN);
    const json = JSON.stringify(out);
    for (const leak of ["Jane", "Doe", "jane@example", "742", "Evergreen", "992841"]) expect(json).not.toContain(leak);
    expect(out.lines[1]).toBe("Service Fee");
    expect(out.nested[0]!.cents).toBe(1234);
    expect(out.nested[0]!.flag).toBe(true);
    expect(out.nested[0]!.none).toBeNull();
    expect(out.sha256).toBe(hash);
    // input not mutated
    expect(obj.lines[0]).toBe("742 Evergreen Way");
  });

  it("escapes strings inside objects by default", () => {
    const out = scrubPiiObject({ a: "<i>x</i>" });
    expect(out.a).toBe("&lt;i&gt;x&lt;/i&gt;");
  });

  it("reduces URLs to a bare domain", () => {
    expect(domainOnly("https://Shop.Example.com:8443/checkout?token=abc#x")).toBe("shop.example.com");
    expect(domainOnly("http://127.0.0.1:8787")).toBe("127.0.0.1");
    expect(domainOnly("shop.example.com/path?sid=1")).toBe("shop.example.com");
  });
});

describe("pii_scrubber: buyer-name discovery from structural context", () => {
  it("discovers a bare name in a buyer block followed by an email or redacted address", () => {
    const html = '<div class="buyer"><h3>Contact &amp; shipping</h3><p>Alex Tester<br>alex.tester@example.invalid<br>742 Evergreen Way</p></div>';
    expect(discoverBuyerNames([html])).toContain("Alex Tester");
    const redacted = '<p>Alex Tester<br>[REDACTED]<br>[REDACTED]</p>';
    expect(discoverBuyerNames([redacted])).toContain("Alex Tester");
  });

  it("discovers labeled and greeting names", () => {
    expect(discoverBuyerNames(["Bill to: Jane Doe"])).toContain("Jane Doe");
    expect(discoverBuyerNames(["Hello, Sam Rivera"])).toContain("Sam Rivera");
  });

  it("does not treat checkout vocabulary as names", () => {
    const names = discoverBuyerNames(["<p>Standard Shipping<br>742 Evergreen Way</p>", "<p>Order Summary<br>x@example.com</p>", "Customer: Guest"]);
    expect(names).toEqual([]);
  });

  it("redacts bare occurrences once discovered", () => {
    const names = discoverBuyerNames(["<p>Alex Tester<br>x@example.invalid</p>"]);
    expect(scrubPiiText("Thanks Alex Tester for shopping", { knownBuyerNames: names, escapeHtml: false })).toBe("Thanks [REDACTED] for shopping");
  });
});

// ---------------------------------------------------------------------------
// Section 10 adversarial audit regressions (post-remediation). Every case below
// leaked or was missed during the independent audit at c92d2e6.
// ---------------------------------------------------------------------------
describe("pii_scrubber: Section 10 adversarial audit regressions", () => {
  const AUDIT_TEXT: { input: string; leaks: string[] }[] = [
    { input: "Ship to: 1420 NW Market St Suite 300, Seattle, WA 98107", leaks: ["1420", "Market", "Seattle", "WA 98107", "98107"] },
    { input: "Billing: P.O. Box 4412, Lavaca, AR 72941", leaks: ["4412", "Lavaca", "AR 72941", "72941"] },
    { input: "Seattle, WA 98107-1234", leaks: ["Seattle", "98107", "1234"] },
    { input: "WA 98107", leaks: ["98107"] },
    { input: "AR 72941-0001", leaks: ["72941"] },
    { input: "[REDACTED], WA 98107", leaks: ["98107"] },
    { input: "479.555.0192 •••• 8831", leaks: ["479", "555", "0192", "8831"] },
    { input: "479-555-0192 •••• 8831", leaks: ["479", "555", "0192", "8831"] },
    { input: "479.555.0192 **** 8831", leaks: ["479", "0192", "8831"] },
    { input: "+1 (479) 555-0192 and •••• 8831", leaks: ["479", "0192", "8831"] },
    { input: "Customer: Dr. Elena Vance", leaks: ["Elena", "Vance"] },
    { input: "Mr. John Smith", leaks: ["John", "Smith"] },
    { input: "Ms. Jane Doe", leaks: ["Jane", "Doe"] },
    { input: "Prof. Jean-Luc Picard", leaks: ["Jean-Luc", "Picard"] },
    { input: "Ship to: Marcus O'Connor", leaks: ["Marcus", "Connor"] },
    { input: "Order for Alex Tester", leaks: ["Alex", "Tester"] },
    { input: "Receipt for Marcus O'Connor", leaks: ["Marcus", "Connor"] },
    { input: "Prepared for Dr. Elena Vance", leaks: ["Elena", "Vance"] },
    { input: "Account: Dr. Elena Vance", leaks: ["Elena", "Vance"] },
    { input: "Recipient: Marcus O'Connor", leaks: ["Marcus", "Connor"] },
    { input: "Buyer: Alex Tester", leaks: ["Alex", "Tester"] },
  ];

  for (const c of AUDIT_TEXT) {
    it("audit: scrubPiiText redacts " + JSON.stringify(c.input), () => {
      const out = scrubPiiText(c.input, PLAIN);
      for (const l of c.leaks) expect(out, out).not.toContain(l);
      expect(out).toContain("[REDACTED]");
    });
  }

  it("audit: discovers honorific, apostrophe and 'for <Name>' buyer names (never the bare honorific)", () => {
    const names = discoverBuyerNames([
      "Customer: Dr. Elena Vance",
      "Ship to: Marcus O'Connor",
      "Order for Alex Tester",
      "Receipt for Jean-Luc Picard",
      "Account: Priya Patel",
      "Recipient: Morgan Lee",
    ]);
    for (const n of ["Elena Vance", "Marcus O'Connor", "Alex Tester", "Jean-Luc Picard", "Priya Patel", "Morgan Lee"]) {
      expect(names, names.join("|")).toContain(n);
    }
    expect(names).not.toContain("Dr");
    expect(names).not.toContain("Dr.");
  });

  it("audit: scrubPiiObject discovers names across fields and redacts 100% of adversarial tokens", () => {
    const obj = {
      buyer: { label: "Customer: Dr. Elena Vance", bare: "Elena Vance" },
      ship: ["Ship to: Marcus O'Connor", "Marcus O'Connor", "Receipt for Jean-Luc Picard", "Jean-Luc Picard"],
      addr: ["Ship to: 1420 NW Market St Suite 300, Seattle, WA 98107", "Billing: P.O. Box 4412, Lavaca, AR 72941"],
      contact: ["479.555.0192 •••• 8831", "elena.vance+shop@example.invalid", "Order ORD-774129"],
      nested: { note: "Order for Alex Tester", again: "Alex Tester" },
    };
    const json = JSON.stringify(scrubPiiObject(obj, PLAIN));
    for (const leak of ["Elena", "Vance", "Marcus", "Connor", "Jean-Luc", "Picard", "Alex", "Tester", "1420", "Seattle", "98107", "4412", "Lavaca", "72941", "479", "555.0192", "8831", "elena.vance", "774129"]) {
      expect(json, "leak " + leak + " in " + json).not.toContain(leak);
    }
  });

  it("audit: does not mistake checkout vocabulary after 'for' for a buyer name", () => {
    for (const s of ["Protection Plan for 2 Years", "Thanks for shopping", "Free Shipping for Orders Over $50"]) {
      expect(scrubPiiText(s, PLAIN)).toBe(s);
    }
  });
});
