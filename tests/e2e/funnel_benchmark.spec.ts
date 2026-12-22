/**
 * Milestone 2 benchmark: multi-step checkout funnel across the 16 price/tax/drip fixtures
 * (7 Shopify/Woo/Stripe drip + 4 ticketing/food-delivery drip + 5 legitimate tax/shipping controls).
 *
 * Walks product -> cart -> shipping -> review in the unpacked extension and asserts:
 *   - Precision >= 90%, Recall >= 85% for junk drip-fee detection (fixture level)
 *   - Tax-vs-junk-fee misclassification < 5% (line-item level) and 0 false alarms on the 5 controls
 *   - p95 per-step observer runtime overhead < 50 ms
 *   - 0 broken checkouts (no page errors, totals unchanged vs. static fixture, navigation intact)
 */
import { test, expect, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, type Harness } from "./extension-harness.ts";
import { FIXTURES, STAGES, type FixtureDef, type Line } from "../../fixtures/catalog.ts";

interface SessionLine { label: string; amountCents: number; category: string; firstSeenStage: string }
interface Session {
  fixtureId: string | null;
  stage: string;
  advertisedPriceCents: number | null;
  currentTotalCents: number | null;
  legitimateTaxCents: number;
  shippingCents: number;
  junkFeesCents: number;
  dripFeeRatioPct: number;
  steps: { stage: string; observerOverheadMs?: number }[];
  lineItems: SessionLine[];
  overheadSamplesMs?: number[];
}

const M2_CATEGORIES = new Set(["shopify_woo_stripe_drip", "ticketing_food_delivery_drip", "legit_tax_shipping_control"]);

function p95(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]!;
}

async function tabIdFor(h: Harness, url: string): Promise<number> {
  return h.serviceWorker.evaluate(async (u) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url === u) ?? tabs.find((x) => (x.url ?? "").startsWith(u));
    return t?.id ?? -1;
  }, url);
}

async function sessionFor(h: Harness, tabId: number): Promise<Session | null> {
  return h.serviceWorker.evaluate(async (id) => {
    const key = "pt_session_tab_" + id;
    const s = await chrome.storage.session.get(key);
    if (s[key]) return s[key];
    const l = await chrome.storage.local.get(key);
    return l[key] ?? null;
  }, tabId) as Promise<Session | null>;
}

async function badgeFor(h: Harness, tabId: number): Promise<{ text: string; color: string }> {
  return h.serviceWorker.evaluate(async (id) => {
    const text = await chrome.action.getBadgeText({ tabId: id });
    const c = (await chrome.action.getBadgeBackgroundColor({ tabId: id })) as unknown as number[];
    return { text, color: c.slice(0, 3).join(",") };
  }, tabId);
}

async function waitForStage(h: Harness, tabId: number, fixtureId: string, stage: string): Promise<Session | null> {
  let last: Session | null = null;
  for (let i = 0; i < 60; i++) {
    last = await sessionFor(h, tabId);
    if (last && last.fixtureId === fixtureId && last.steps.some((s) => s.stage === stage)) return last;
    await new Promise((r) => setTimeout(r, 50));
  }
  return last;
}

const KIND_TO_GROUP: Record<Line["kind"], "item" | "tax" | "shipping" | "junk" | "addon"> = {
  item: "item",
  tax: "tax",
  deposit: "tax",
  shipping: "shipping",
  junk: "junk",
  addon: "addon",
};

function groupOf(category: string): string {
  if (category === "statutory_tax" || category === "statutory_deposit") return "tax";
  if (category === "shipping") return "shipping";
  if (category === "junk_fee") return "junk";
  if (category === "addon") return "addon";
  return "item";
}

test.describe("M2 funnel benchmark (16 price/tax/drip fixtures)", () => {
  let h: Harness;
  test.beforeAll(async () => {
    h = await launchWithExtension();
  });
  test.afterAll(async () => {
    await h?.close();
  });

  test("precision/recall/misclassification/overhead/broken-checkout thresholds", async () => {
    const fixtures = FIXTURES.filter((f) => M2_CATEGORIES.has(f.category));
    expect(fixtures).toHaveLength(16);

    let tp = 0, fp = 0, fn = 0, tn = 0;
    let lineTotal = 0, lineWrong = 0;
    const misclassified: string[] = [];
    const overhead: number[] = [];
    const broken: string[] = [];
    const controlFalseAlarms: string[] = [];
    const rows: Record<string, unknown>[] = [];
    let valueMismatches = 0;

    const page: Page = await h.context.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(String(e)));

    for (const f of fixtures as FixtureDef[]) {
      const errBefore = pageErrors.length;
      let tabId = -1;
      let session: Session | null = null;
      let failure = "";
      try {
        for (const stage of STAGES) {
          const url = h.baseUrl + "/fixtures/" + f.id + "/" + stage;
          if (stage === "product") {
            await page.goto(url, { waitUntil: "load" });
          } else {
            // Navigate the way a shopper would: click the fixture's next-step link.
            await Promise.all([page.waitForURL(url, { timeout: 10000 }), page.click("#next-step")]);
          }
          if (tabId < 0) tabId = await tabIdFor(h, h.baseUrl + "/fixtures/" + f.id + "/product");
          session = await waitForStage(h, tabId, f.id, stage);
          if (!session || !session.steps.some((s) => s.stage === stage)) failure = "no snapshot for stage " + stage;
          if (stage !== "product") {
            const shown = await page.locator('[data-testid="order-total"]').textContent();
            const expected = "$" + (f.lines[stage].reduce((a, l) => a + l.cents, 0) / 100).toFixed(2);
            if ((shown ?? "").trim() !== expected) failure = "order total changed at " + stage + ": " + shown + " vs " + expected;
            const nextCount = await page.locator("#next-step").count();
            if (stage !== "review" && nextCount !== 1) failure = "next-step link missing at " + stage;
          }
        }
      } catch (e) {
        failure = "navigation error: " + String(e).slice(0, 200);
      }
      if (pageErrors.length > errBefore) failure = failure || "page error: " + pageErrors.slice(errBefore).join("; ");
      if (failure) broken.push(f.id + ": " + failure);

      const s = session;
      const predicted = !!s && s.junkFeesCents > 0;
      const actual = f.groundTruth.expectedJunkFeeAlert;
      if (predicted && actual) tp++;
      else if (predicted && !actual) fp++;
      else if (!predicted && actual) fn++;
      else tn++;
      if (f.category === "legit_tax_shipping_control" && predicted) controlFalseAlarms.push(f.id);

      // Line-item classification vs ground truth (review-stage lines).
      const truth = new Map(f.lines.review.map((l) => [l.label, KIND_TO_GROUP[l.kind]]));
      for (const l of s?.lineItems ?? []) {
        const t = truth.get(l.label);
        if (!t) continue;
        if (t === "item" || t === "addon") continue;
        lineTotal++;
        const g = groupOf(l.category);
        const bad = t === "junk" ? g !== "junk" : g === "junk" || (t === "tax" && g === "shipping") || (t === "shipping" && g === "tax");
        if (bad) {
          lineWrong++;
          misclassified.push(f.id + ": " + l.label + " -> " + l.category);
        }
      }
      // Missing lines count as misclassification too.
      const seenLabels = new Set((s?.lineItems ?? []).map((l) => l.label));
      for (const l of f.lines.review) {
        if (l.kind === "item" || l.kind === "addon") continue;
        if (!seenLabels.has(l.label)) {
          lineTotal++;
          lineWrong++;
          misclassified.push(f.id + ": missing line " + l.label);
        }
      }

      if (s) {
        if (s.advertisedPriceCents !== f.groundTruth.advertisedPriceCents) valueMismatches++;
        if (s.currentTotalCents !== f.groundTruth.finalTotalCents) valueMismatches++;
        if (s.junkFeesCents !== f.groundTruth.junkFeesCents) valueMismatches++;
        for (const st of s.steps) if (typeof st.observerOverheadMs === "number") overhead.push(st.observerOverheadMs);
      }
      const badge = tabId >= 0 ? await badgeFor(h, tabId) : { text: "?", color: "?" };
      rows.push({
        n: f.n,
        id: f.id,
        category: f.category,
        expectedAlert: actual,
        predictedAlert: predicted,
        advertised: s?.advertisedPriceCents ?? null,
        total: s?.currentTotalCents ?? null,
        tax: s?.legitimateTaxCents ?? null,
        shipping: s?.shippingCents ?? null,
        junk: s?.junkFeesCents ?? null,
        ratioPct: s?.dripFeeRatioPct ?? null,
        gtRatioPct: f.groundTruth.dripFeeRatioPct,
        badge: badge.text,
        badgeColor: badge.color,
        stages: s?.steps.map((x) => x.stage).join(">") ?? "",
        broken: failure || null,
      });
    }
    await page.close();

    const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
    const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
    const misclassRate = lineTotal ? lineWrong / lineTotal : 0;
    const p95ms = p95(overhead);
    const report = {
      fixtures: fixtures.length,
      tp, fp, fn, tn,
      precisionPct: Math.round(precision * 10000) / 100,
      recallPct: Math.round(recall * 10000) / 100,
      lineItemsEvaluated: lineTotal,
      lineItemsMisclassified: lineWrong,
      taxVsJunkMisclassificationPct: Math.round(misclassRate * 10000) / 100,
      misclassified,
      controlFalseAlarms,
      overheadSamples: overhead.length,
      overheadMaxMs: overhead.length ? Math.max(...overhead) : 0,
      p95OverheadMs: Math.round(p95ms * 1000) / 1000,
      brokenCheckouts: broken.length,
      broken,
      valueMismatches,
      rows,
    };
    mkdirSync(join(process.cwd(), "test-results"), { recursive: true });
    writeFileSync(join(process.cwd(), "test-results", "m2_funnel_benchmark.json"), JSON.stringify(report, null, 2) + "\n");
    console.log("[M2 benchmark] " + JSON.stringify({ ...report, rows: undefined }));
    console.table(rows);

    expect(report.precisionPct).toBeGreaterThanOrEqual(90);
    expect(report.recallPct).toBeGreaterThanOrEqual(85);
    expect(report.taxVsJunkMisclassificationPct).toBeLessThan(5);
    expect(controlFalseAlarms).toEqual([]);
    expect(overhead.length).toBeGreaterThanOrEqual(16 * 4);
    expect(p95ms).toBeLessThan(50);
    expect(broken).toEqual([]);
  });

  test("popup renders the live Drip-Fee Ratio breakdown for the active tab", async () => {
    const page = await h.context.newPage();
    for (const stage of STAGES) await page.goto(h.baseUrl + "/fixtures/shopify-drip-48/" + stage, { waitUntil: "load" });
    const tabId = await tabIdFor(h, h.baseUrl + "/fixtures/shopify-drip-48/review");
    await waitForStage(h, tabId, "shopify-drip-48", "review");
    const popup = await h.context.newPage();
    await popup.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "load" });
    // The popup queries the active tab; the popup itself became active, so query by tab id explicitly.
    const res = await popup.evaluate(async (id) => chrome.runtime.sendMessage({ type: "PT_GET_SESSION", tabId: id }), tabId);
    expect(res.session.dripFeeRatioPct).toBe(48);
    expect(res.badge.text).toBe("+48%");
    const badge = await badgeFor(h, tabId);
    expect(badge.text).toBe("+48%");
    await popup.bringToFront();
    await page.bringToFront();
    await popup.reload();
    await expect(popup.locator("#pt-ratio")).toHaveText("+48%");
    await expect(popup.locator("#pt-junk")).toHaveText("$24.00");
    await expect(popup.locator("#pt-lines tbody tr")).toHaveCount(4);
    await expect(popup.locator("#pt-stages li.current")).toHaveText("Review");
    await popup.close();
    await page.close();
  });

  test("advertised price survives a service-worker restart (persisted session)", async () => {
    const page = await h.context.newPage();
    await page.goto(h.baseUrl + "/fixtures/woo-drip-15/product", { waitUntil: "load" });
    const tabId = await tabIdFor(h, h.baseUrl + "/fixtures/woo-drip-15/product");
    await waitForStage(h, tabId, "woo-drip-15", "product");
    // Drop the in-memory copy by clearing session storage; local mirror must restore it.
    await h.serviceWorker.evaluate(async (id) => chrome.storage.session.remove("pt_session_tab_" + id), tabId);
    for (const stage of ["cart", "shipping", "review"]) await page.goto(h.baseUrl + "/fixtures/woo-drip-15/" + stage, { waitUntil: "load" });
    const s = await waitForStage(h, tabId, "woo-drip-15", "review");
    expect(s?.advertisedPriceCents).toBe(4000);
    expect(s?.junkFeesCents).toBe(600);
    expect(s?.dripFeeRatioPct).toBe(15);
    await page.close();
  });
});
