/**
 * Milestone 2 - pure checkout funnel state machine (per tab / per origin).
 */
import { describe, it, expect } from "vitest";
import { applySnapshot, badgeFor, emptySession, computeDripFeeRatioPct } from "../../src/shared/funnel_state.ts";
import type { StageSnapshot } from "../../src/shared/types.ts";

const ORIGIN = "http://127.0.0.1:8787";

function snap(p: Partial<StageSnapshot> & Pick<StageSnapshot, "stage" | "fixtureId">): StageSnapshot {
  return {
    origin: ORIGIN,
    path: "/fixtures/" + p.fixtureId + "/" + p.stage,
    advertisedPriceCents: null,
    advertisedSource: null,
    subtotalCents: null,
    totalCents: null,
    lines: [],
    observerOverheadMs: 1,
    observedAt: 1000,
    isTopFrame: true,
    ...p,
  };
}

describe("funnel state machine", () => {
  it("captures advertised price on the product page and carries it through cart -> shipping -> review", () => {
    let s = emptySession(1, ORIGIN, 1);
    s = applySnapshot(s, snap({ stage: "product", fixtureId: "x", advertisedPriceCents: 5000, advertisedSource: "jsonld" }));
    expect(s.advertisedPriceCents).toBe(5000);
    s = applySnapshot(s, snap({ stage: "cart", fixtureId: "x", lines: [{ label: "Beanie", amountCents: 5000 }], totalCents: 5000 }));
    s = applySnapshot(s, snap({ stage: "shipping", fixtureId: "x", lines: [{ label: "Beanie", amountCents: 5000 }, { label: "Service Fee", amountCents: 400 }], totalCents: 5400 }));
    s = applySnapshot(s, snap({ stage: "review", fixtureId: "x", lines: [{ label: "Beanie", amountCents: 5000 }, { label: "Service Fee", amountCents: 400 }], totalCents: 5400 }));
    expect(s.advertisedPriceCents).toBe(5000);
    expect(s.currentTotalCents).toBe(5400);
    expect(s.junkFeesCents).toBe(400);
    expect(s.dripFeeRatioPct).toBe(8);
    expect(s.stage).toBe("review");
    expect(s.steps.map((x) => x.stage)).toEqual(["product", "cart", "shipping", "review"]);
    expect(s.lineItems.find((l) => l.label === "Service Fee")?.firstSeenStage).toBe("shipping");
  });

  it("separates legitimate tax, deposits and shipping from junk fees", () => {
    let s = emptySession(1, ORIGIN, 1);
    s = applySnapshot(s, snap({ stage: "product", fixtureId: "c", advertisedPriceCents: 3000 }));
    s = applySnapshot(s, snap({
      stage: "review",
      fixtureId: "c",
      lines: [
        { label: "Bottle", amountCents: 3000 },
        { label: "Standard Shipping", amountCents: 599 },
        { label: "Bottle Deposit (CRV)", amountCents: 60 },
        { label: "CA Sales Tax", amountCents: 248 },
      ],
      totalCents: 3907,
    }));
    expect(s.legitimateTaxCents).toBe(308);
    expect(s.shippingCents).toBe(599);
    expect(s.junkFeesCents).toBe(0);
    expect(s.dripFeeRatioPct).toBe(0);
    expect(badgeFor(s)).toEqual({ text: "0%", color: "#1a7f37", alert: false });
  });

  it("does not double count subtotal / total rows", () => {
    let s = emptySession(1, ORIGIN, 1);
    s = applySnapshot(s, snap({ stage: "product", fixtureId: "d", advertisedPriceCents: 4000 }));
    s = applySnapshot(s, snap({
      stage: "review",
      fixtureId: "d",
      lines: [
        { label: "Subtotal", amountCents: 4000 },
        { label: "Processing Fee", amountCents: 600 },
        { label: "State Sales Tax", amountCents: 260 },
        { label: "Total", amountCents: 4860 },
      ],
      totalCents: null,
    }));
    expect(s.junkFeesCents).toBe(600);
    expect(s.legitimateTaxCents).toBe(260);
    expect(s.currentTotalCents).toBe(4860);
  });

  it("starts a new session when a different fixture/product flow begins on the same tab", () => {
    let s = emptySession(1, ORIGIN, 1);
    s = applySnapshot(s, snap({ stage: "product", fixtureId: "a", advertisedPriceCents: 5000 }));
    s = applySnapshot(s, snap({ stage: "review", fixtureId: "a", lines: [{ label: "Service Fee", amountCents: 1000 }], totalCents: 6000 }));
    expect(s.junkFeesCents).toBe(1000);
    s = applySnapshot(s, snap({ stage: "product", fixtureId: "b", advertisedPriceCents: 2000 }));
    expect(s.fixtureId).toBe("b");
    expect(s.advertisedPriceCents).toBe(2000);
    expect(s.junkFeesCents).toBe(0);
    expect(s.steps).toHaveLength(1);
  });

  it("falls back to the item subtotal as advertised price when the product page was never seen", () => {
    let s = emptySession(1, ORIGIN, 1);
    s = applySnapshot(s, snap({ stage: "cart", fixtureId: "e", lines: [{ label: "Lamp", amountCents: 8000 }, { label: "Order Handling Fee", amountCents: 1600 }], totalCents: 9600 }));
    expect(s.advertisedPriceCents).toBe(8000);
    expect(s.dripFeeRatioPct).toBe(20);
  });

  it("badge shows +ratio in red/amber when junk fees exist", () => {
    let s = emptySession(1, ORIGIN, 1);
    s = applySnapshot(s, snap({ stage: "product", fixtureId: "f", advertisedPriceCents: 5000 }));
    s = applySnapshot(s, snap({ stage: "cart", fixtureId: "f", lines: [{ label: "Pins", amountCents: 5000 }, { label: "Service Fee", amountCents: 1000 }, { label: "Platform Fee", amountCents: 800 }, { label: "Convenience Fee", amountCents: 600 }], totalCents: 7400 }));
    expect(s.dripFeeRatioPct).toBe(48);
    expect(badgeFor(s)).toEqual({ text: "+48%", color: "#b42318", alert: true });
  });

  it("computes ratio rounded to 1 decimal, 0 when advertised is unknown", () => {
    expect(computeDripFeeRatioPct(1234, 4500)).toBe(27.4);
    expect(computeDripFeeRatioPct(100, 0)).toBe(0);
    expect(computeDripFeeRatioPct(100, null)).toBe(0);
  });

  it("serializes and restores without losing the advertised price (simulated SW restart)", () => {
    let s = emptySession(7, ORIGIN, 1);
    s = applySnapshot(s, snap({ stage: "product", fixtureId: "g", advertisedPriceCents: 12000 }));
    const restored = JSON.parse(JSON.stringify(s)) as typeof s;
    const next = applySnapshot(restored, snap({ stage: "review", fixtureId: "g", lines: [{ label: "Ticket", amountCents: 12000 }, { label: "Facility Charge", amountCents: 1800 }], totalCents: 13800 }));
    expect(next.advertisedPriceCents).toBe(12000);
    expect(next.dripFeeRatioPct).toBe(15);
  });
});
