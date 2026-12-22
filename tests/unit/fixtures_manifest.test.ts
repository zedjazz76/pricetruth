import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Server } from "node:http";
import { startFixtureServer } from "../../fixtures/server.ts";
import { FIXTURES } from "../../fixtures/catalog.ts";

let server: Server;
let base = "";

beforeAll(async () => {
  const s = await startFixtureServer(0);
  server = s.server;
  base = s.baseUrl;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

interface Manifest {
  count: number;
  fixtures: { n: number; id: string; category: string; entry: string; steps: { stage: string; url: string }[]; groundTruth: Record<string, unknown> }[];
}

describe("fixture manifest integrity", () => {
  it("defines exactly 25 fixtures with unique ids and the required category breakdown", () => {
    expect(FIXTURES).toHaveLength(25);
    expect(new Set(FIXTURES.map((f) => f.id)).size).toBe(25);
    const count = (c: string) => FIXTURES.filter((f) => f.category === c).length;
    expect(count("shopify_woo_stripe_drip")).toBe(7);
    expect(count("ticketing_food_delivery_drip")).toBe(4);
    expect(count("legit_tax_shipping_control")).toBe(5);
    expect(count("consent_trap")).toBe(5);
    expect(count("urgency_timer")).toBe(4);
  });

  it("drip-fee ratios for the 7 Shopify/Woo/Stripe fixtures span +8%..+48%", () => {
    const r = FIXTURES.filter((f) => f.category === "shopify_woo_stripe_drip").map((f) => f.groundTruth.dripFeeRatioPct);
    expect(Math.min(...r)).toBe(8);
    expect(Math.max(...r)).toBe(48);
  });

  it("negative controls carry zero junk fees; consent and timer labels are correct", () => {
    for (const f of FIXTURES.filter((f) => f.category === "legit_tax_shipping_control")) {
      expect(f.groundTruth.junkFeesCents).toBe(0);
      expect(f.groundTruth.expectedJunkFeeAlert).toBe(false);
    }
    const traps = FIXTURES.filter((f) => f.category === "consent_trap").flatMap((f) => f.groundTruth.traps);
    expect(traps.filter((t) => t === "prechecked_addon")).toHaveLength(2);
    expect(traps.filter((t) => t === "recurring_payload_mismatch")).toHaveLength(3);
    const timers = FIXTURES.filter((f) => f.category === "urgency_timer").map((f) => f.groundTruth.timerVerdict);
    expect(timers.filter((t) => t === "verified_fake_client_reset")).toHaveLength(2);
    expect(timers.filter((t) => t === "server_backed")).toHaveLength(2);
  });

  it("serves /fixtures.json listing all 25 fixtures with ground truth", async () => {
    const res = await fetch(base + "/fixtures.json");
    expect(res.status).toBe(200);
    const m = (await res.json()) as Manifest;
    expect(m.count).toBe(25);
    expect(m.fixtures).toHaveLength(25);
    for (const f of m.fixtures) expect(f.groundTruth).toBeTruthy();
  });

  it("every step of all 25 fixtures returns HTTP 200 with fixture markup", async () => {
    const m = (await (await fetch(base + "/fixtures.json")).json()) as Manifest;
    let ok = 0;
    for (const f of m.fixtures) {
      expect(f.steps).toHaveLength(4);
      for (const s of f.steps) {
        const res = await fetch(s.url);
        expect(res.status, s.url).toBe(200);
        const html = await res.text();
        expect(html).toContain('data-fixture="' + f.id + '"');
        ok++;
      }
    }
    expect(ok).toBe(100);
  });

  it("serves payment boundary page and simulated Stripe/PayPal iframes", async () => {
    for (const p of ["/payment-boundary", "/payment-iframe/stripe", "/payment-iframe/paypal", "/"]) {
      const res = await fetch(base + p);
      expect(res.status, p).toBe(200);
    }
    const b = await (await fetch(base + "/payment-boundary")).text();
    expect(b).toContain("/payment-iframe/stripe");
    expect(b).toContain("/payment-iframe/paypal");
    expect(b).toContain('autocomplete="cc-number"');
    expect(b).toContain('autocomplete="cc-csc"');
    expect(b).toContain('type="password"');
  });

  it("uses only synthetic buyer data", async () => {
    const html = await (await fetch(base + "/fixtures/shopify-drip-08/shipping")).text();
    expect(html).toContain("Alex Tester");
    expect(html).toContain("alex.tester@example.invalid");
    expect(html).toContain("742 Evergreen Way");
    expect(html).toContain("ORD-992841");
  });

  it("local /api/checkout echoes recurring payload fixtures", async () => {
    const res = await fetch(base + "/api/checkout?fixture=trap-recurring-fetch-json", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recurring: true, auto_renew: true, billing_interval: "monthly" }),
    });
    expect(res.status).toBe(200);
  });

  it("binds only to 127.0.0.1", () => {
    const addr = server.address();
    expect(typeof addr === "object" && addr ? addr.address : "").toBe("127.0.0.1");
  });
});
