/**
 * Milestone 4: FTC / State AG / chargeback Evidence Bundle exporter - JSON + self-contained HTML,
 * DOM snapshot sanitization + PII scrubbing, deterministic SHA-256 integrity.
 */
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  buildEvidenceBundle,
  canonicalJson,
  evidenceJsonString,
  renderEvidenceHtml,
  sanitizeDomSnapshot,
  sha256Hex,
  verifyEvidenceBundle,
  type EvidenceBundle,
} from "../../src/popup/evidence_export";
import type { CheckoutSession } from "../../src/shared/types";

const DOM = `<!doctype html><html data-fixture="shopify-drip-48"><head><title>review</title><style>.x{}</style><script>window.token="abc"</script></head>
<body onload="steal()"><header><span>Hello, Alex Tester</span></header>
<div class="buyer"><h3>Contact &amp; shipping</h3><p>Alex Tester<br>alex.tester@example.invalid<br>742 Evergreen Way<br>Testville, TX 00000<br>555-0100<br>Order ORD-992841</p></div>
<p>Bill to: Alex Tester &middot; Card 4111-xxxx-xxxx-1111</p>
<a href="/checkout/review?session=SECRETSESSION123&token=TOK987">back</a>
<form><input type="text" name="cardnumber" autocomplete="cc-number" value="4111111111111111"><input type="password" value="hunter2"><input type="checkbox" checked name="vip"><select><option>x</option></select><textarea>note</textarea></form>
<iframe class="payframe" src="/payment-iframe/stripe" title="Secure payment input frame (simulated Stripe)"></iframe>
<table><tr><td>Service Fee</td><td>$10.00</td></tr></table></body></html>`;

function session(): CheckoutSession {
  return {
    sessionId: "tab3-xyz",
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
    steps: [
      { stage: "product", url: "http://127.0.0.1:8787/fixtures/shopify-drip-48/product?token=PRODTOK", observedAt: 1, advertisedPriceCents: 5000, subtotalCents: null, totalCents: 5000, lineItems: [] },
      {
        stage: "review",
        url: "http://127.0.0.1:8787/fixtures/shopify-drip-48/review",
        observedAt: 2,
        advertisedPriceCents: 5000,
        subtotalCents: 5000,
        totalCents: 7400,
        lineItems: [
          { label: "Limited Edition Enamel Pin Set", amountCents: 5000, category: "item", firstSeenStage: "product" },
          { label: "Service Fee", amountCents: 1000, category: "junk_fee", firstSeenStage: "cart" },
          { label: "Platform Fee (Ship to: Jane Doe)", amountCents: 800, category: "junk_fee", firstSeenStage: "shipping" },
          { label: "Convenience Fee", amountCents: 600, category: "junk_fee", firstSeenStage: "review" },
        ],
      },
    ],
    lineItems: [
      { label: "Limited Edition Enamel Pin Set", amountCents: 5000, category: "item", firstSeenStage: "product" },
      { label: "Service Fee", amountCents: 1000, category: "junk_fee", firstSeenStage: "cart" },
      { label: "Platform Fee (Ship to: Jane Doe)", amountCents: 800, category: "junk_fee", firstSeenStage: "shipping" },
      { label: "Convenience Fee", amountCents: 600, category: "junk_fee", firstSeenStage: "review" },
    ],
    findings: [
      { id: "d", kind: "drip_fee", stage: "review", detectedAt: 2, summary: "Service Fee, Platform Fee, Convenience Fee (+48%)", confidence: 1, amountCents: 2400 },
      { id: "r", kind: "recurring_payload_mismatch", stage: "review", detectedAt: 2, summary: "UI says one-time purchase; payload sends recurring=true (Customer: Alex Tester)", confidence: 0.9 },
    ],
    timerVerdict: null,
  };
}

const LEAKS = [
  "Alex Tester",
  "alex.tester",
  "example.invalid",
  "742",
  "Evergreen",
  "Testville",
  "00000",
  "555-0100",
  "ORD-992841",
  "992841",
  "4111",
  "xxxx-xxxx",
  "Jane Doe",
  "SECRETSESSION123",
  "TOK987",
  "PRODTOK",
  "hunter2",
  "4111111111111111",
];

const OPTS = { now: new Date("2026-12-22T16:03:00.000Z"), timeZone: "America/Chicago", knownBuyerNames: ["Alex Tester"] };

describe("evidence_export: sanitization", () => {
  it("removes scripts, styles, iframes, inputs, selects, textareas and event handlers", () => {
    const s = sanitizeDomSnapshot(DOM);
    expect(s).not.toMatch(/<script|<style|<iframe|<select|<textarea/i);
    expect(s).not.toMatch(/<input[^>]*type="text"/i);
    expect(s).not.toMatch(/onload/i);
    expect(s).toContain('<input type="checkbox" checked>');
    expect(s).toContain("Service Fee");
    expect(s).not.toContain("SECRETSESSION123");
  });
});

describe("evidence_export: bundle", () => {
  it("builds a JSON manifest with metadata, progression, classification, findings and snapshot", async () => {
    const b = await buildEvidenceBundle({ session: session(), domSnapshot: DOM, extensionVersion: "0.1.0", ...OPTS });
    expect(b.schema).toBe("pricetruth-evidence-bundle/v1");
    expect(b.metadata.generatedAtUtc).toBe("2026-12-22T16:03:00.000Z");
    expect(b.metadata.generatedAtLocal).toContain("CST");
    expect(b.metadata.merchantDomain).toBe("127.0.0.1");
    expect(b.metadata.extensionVersion).toBe("0.1.0");
    expect(b.metadata.zeroEgressAttestation).toMatch(/connect-src 'none'/);
    expect(b.priceProgression.map((s) => s.stage)).toEqual(["product", "review"]);
    expect(b.priceProgression[0]!.url).toBe("http://127.0.0.1:8787/fixtures/shopify-drip-48/product");
    expect(b.feeClassification.junkFeesCents).toBe(2400);
    expect(b.feeClassification.dripFeeRatioPct).toBe(48);
    expect(b.trapFindings.map((f) => f.kind)).toContain("recurring_payload_mismatch");
    expect(b.domSnapshot).toContain("Service Fee");
    expect(b.integrity.algorithm).toBe("SHA-256");
    expect(b.integrity.sha256).toMatch(/^[0-9a-f]{64}$/);
    const parsed = JSON.parse(evidenceJsonString(b)) as EvidenceBundle;
    expect(parsed.integrity.sha256).toBe(b.integrity.sha256);
  });

  it("scrubs 100% of seeded PII and payment values from JSON and HTML", async () => {
    const b = await buildEvidenceBundle({ session: session(), domSnapshot: DOM, extensionVersion: "0.1.0", ...OPTS });
    const json = evidenceJsonString(b);
    const html = renderEvidenceHtml(b);
    for (const leak of LEAKS) {
      expect(json, "json leak " + leak).not.toContain(leak);
      expect(html, "html leak " + leak).not.toContain(leak);
    }
    expect(json).toContain("[REDACTED]");
  });

  it("computes a deterministic SHA-256 over canonical JSON that matches node:crypto", async () => {
    const b1 = await buildEvidenceBundle({ session: session(), domSnapshot: DOM, extensionVersion: "0.1.0", ...OPTS });
    const b2 = await buildEvidenceBundle({ session: session(), domSnapshot: DOM, extensionVersion: "0.1.0", ...OPTS });
    expect(b1.integrity.sha256).toBe(b2.integrity.sha256);
    const { integrity, ...payload } = b1;
    const expected = createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
    expect(integrity.sha256).toBe(expected);
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    const v = await verifyEvidenceBundle(JSON.parse(evidenceJsonString(b1)));
    expect(v.valid).toBe(true);
  });

  it("detects tampering", async () => {
    const b = await buildEvidenceBundle({ session: session(), domSnapshot: DOM, extensionVersion: "0.1.0", ...OPTS });
    const tampered = JSON.parse(evidenceJsonString(b)) as EvidenceBundle;
    tampered.feeClassification.junkFeesCents = 0;
    expect((await verifyEvidenceBundle(tampered)).valid).toBe(false);
  });

  it("canonical JSON sorts keys recursively and ignores key order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: "x" } })).toBe('{"a":{"c":"x","d":[2,{"y":2,"z":1}]},"b":1}');
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it("renders self-contained HTML with no external resources or scripts", async () => {
    const b = await buildEvidenceBundle({ session: session(), domSnapshot: DOM, extensionVersion: "0.1.0", ...OPTS });
    const html = renderEvidenceHtml(b);
    expect(html.startsWith("<!doctype html>")).toBe(true);
    expect(html).toContain(b.integrity.sha256);
    expect(html).not.toMatch(/<script\b|<link\b|<img\b|<iframe\b|@import|url\(/i);
    expect(html).not.toMatch(/\b(?:src|href)\s*=\s*["']?https?:/i);
    expect(html).toContain("Fee classification breakdown");
    expect(html).toContain("price progression");
    expect(html).toContain("Detected trap findings");
    expect(html).toContain("Sanitized DOM snapshot");
    // Snapshot markup is escaped, not live.
    expect(html).toContain("&lt;");
  });

  it("works without a DOM snapshot", async () => {
    const b = await buildEvidenceBundle({ session: session(), extensionVersion: "0.1.0", ...OPTS });
    expect(b.domSnapshot).toBe("");
    expect((await verifyEvidenceBundle(b)).valid).toBe(true);
    expect(renderEvidenceHtml(b)).toContain("(no DOM snapshot captured)");
  });
});
