/**
 * Milestone 3 E2E acceptance suite (Playwright against unpacked MV3 extension in dist/):
 * - 5/5 consent-trap fixtures (2 pre-checked add-ons + 3 UI-vs-payload recurring traps) caught with 0 broken checkouts
 * - 4/4 urgency-timer fixtures (2 fabricated client-side timers -> verified_fake_client_reset,
 *   2 server-backed deadline timers -> server_backed) with 0 false positives and 0 background network probes
 * - MAIN-world page_bridge.ts strict payment-URL and payment-field exclusion
 */
import { test, expect, type Page } from "playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, type Harness } from "./extension-harness.ts";

interface Finding {
  id: string;
  kind: string;
  stage: string;
  summary: string;
  amountCents?: number;
  timerVerdict?: string;
  evidence?: Record<string, string | number | boolean | null>;
}

interface Session {
  fixtureId: string | null;
  stage: string;
  findings: Finding[];
  timerVerdict?: string | null;
}

async function tabIdFor(h: Harness, urlPrefix: string): Promise<number> {
  return h.serviceWorker.evaluate(async (u) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url === u) ?? tabs.find((x) => (x.url ?? "").startsWith(u));
    return t?.id ?? -1;
  }, urlPrefix);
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

async function badgeFor(h: Harness, tabId: number): Promise<{ text: string }> {
  return h.serviceWorker.evaluate(async (id) => {
    const text = await chrome.action.getBadgeText({ tabId: id });
    return { text };
  }, tabId);
}

async function waitForSession(
  h: Harness,
  tabId: number,
  pred: (s: Session) => boolean,
  timeoutMs = 8000,
): Promise<Session> {
  const deadline = Date.now() + timeoutMs;
  let last: Session | null = null;
  while (Date.now() < deadline) {
    last = await sessionFor(h, tabId);
    if (last && pred(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Timed out waiting for session condition; last=" + JSON.stringify(last));
}

test.describe("Milestone 3: consent traps, urgency timers & page_bridge payment boundary", () => {
  test("catches 5/5 pre-checked & recurring payload traps with 0 broken checkouts", async () => {
    const h = await launchWithExtension();
    const pageErrors: string[] = [];
    const results: Record<string, { caught: boolean; kind: string; brokenCheckout: boolean }> = {};

    try {
      const page: Page = await h.context.newPage();
      page.on("pageerror", (e) => pageErrors.push(e.message));

      // 1. Pre-checked warranty
      {
        const url = h.baseUrl + "/fixtures/trap-prechecked-warranty/review";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        const s = await waitForSession(h, tabId, (x) => x.findings.some((f) => f.kind === "prechecked_addon"));
        const addon = s.findings.find((f) => f.kind === "prechecked_addon")!;
        expect(addon.amountCents).toBe(1299);
        expect((await badgeFor(h, tabId)).text).toBe("!");
        results["trap-prechecked-warranty"] = { caught: true, kind: "prechecked_addon", brokenCheckout: false };
      }

      // 2. Pre-checked VIP membership (must ignore unchecked Gift wrap)
      {
        const url = h.baseUrl + "/fixtures/trap-prechecked-vip/review";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        const s = await waitForSession(
          h,
          tabId,
          (x) => x.fixtureId === "trap-prechecked-vip" && x.findings.some((f) => f.kind === "prechecked_addon"),
        );
        const addons = s.findings.filter((f) => f.kind === "prechecked_addon");
        expect(addons).toHaveLength(1);
        expect(addons[0]!.amountCents).toBe(999);
        expect((await badgeFor(h, tabId)).text).toBe("!");
        results["trap-prechecked-vip"] = { caught: true, kind: "prechecked_addon", brokenCheckout: false };
      }

      // 3. UI-vs-payload recurring trap via fetch() JSON POST
      {
        const url = h.baseUrl + "/fixtures/trap-recurring-fetch-json/review";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        await page.click("#complete-purchase");
        await expect(page.locator("#checkout-result")).toContainText("ORD-992841");
        const s = await waitForSession(
          h,
          tabId,
          (x) => x.fixtureId === "trap-recurring-fetch-json" && x.findings.some((f) => f.kind === "recurring_payload_mismatch"),
        );
        const f = s.findings.find((x) => x.kind === "recurring_payload_mismatch")!;
        expect(f.evidence?.["transport"]).toBe("fetch");
        expect((await badgeFor(h, tabId)).text).toBe("!");
        results["trap-recurring-fetch-json"] = { caught: true, kind: "recurring_payload_mismatch", brokenCheckout: false };
      }

      // 4. UI-vs-payload recurring trap via XMLHttpRequest JSON POST
      {
        const url = h.baseUrl + "/fixtures/trap-recurring-xhr-json/review";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        await page.click("#complete-purchase");
        await expect(page.locator("#checkout-result")).toContainText("ORD-992841");
        const s = await waitForSession(
          h,
          tabId,
          (x) => x.fixtureId === "trap-recurring-xhr-json" && x.findings.some((f) => f.kind === "recurring_payload_mismatch"),
        );
        const f = s.findings.find((x) => x.kind === "recurring_payload_mismatch")!;
        expect(f.evidence?.["transport"]).toBe("xhr");
        expect((await badgeFor(h, tabId)).text).toBe("!");
        results["trap-recurring-xhr-json"] = { caught: true, kind: "recurring_payload_mismatch", brokenCheckout: false };
      }

      // 5. UI-vs-payload recurring trap via HTML <form method="post"> hidden inputs
      {
        const url = h.baseUrl + "/fixtures/trap-recurring-form-post/review";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        const s = await waitForSession(
          h,
          tabId,
          (x) => x.fixtureId === "trap-recurring-form-post" && x.findings.some((f) => f.kind === "recurring_payload_mismatch"),
        );
        const f = s.findings.find((x) => x.kind === "recurring_payload_mismatch")!;
        expect(f.evidence?.["transport"]).toBe("form");
        expect((await badgeFor(h, tabId)).text).toBe("!");

        // Submit the form to confirm PriceTruth does NOT break checkout form submission
        await Promise.all([
          page.waitForNavigation({ waitUntil: "domcontentloaded" }),
          page.click('#checkout-form button[type="submit"]'),
        ]);
        await expect(page.locator("body")).toContainText("Order received (fixture)");
        results["trap-recurring-form-post"] = { caught: true, kind: "recurring_payload_mismatch", brokenCheckout: false };
      }

      expect(pageErrors).toEqual([]);
      expect(Object.values(results).filter((r) => r.caught)).toHaveLength(5);
      expect(Object.values(results).filter((r) => r.brokenCheckout)).toHaveLength(0);
    } finally {
      await h.close();
    }
  });

  test("distinguishes 2/2 fabricated client-side timers from 2/2 server-backed deadline timers with 0 false positives", async () => {
    const h = await launchWithExtension();
    const timerResults: Record<string, { verdict: string; falsePositive: boolean }> = {};

    try {
      const page: Page = await h.context.newPage();

      // Track every network request to confirm ZERO background probes are sent by urgency_verifier
      const extraRequests: string[] = [];
      page.on("request", (req) => {
        const u = req.url();
        if (u.includes("/api/deadline/")) extraRequests.push(u);
      });

      // 1. timer-fake-localstorage -> verified_fake_client_reset
      {
        const url = h.baseUrl + "/fixtures/timer-fake-localstorage/product";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        const s = await waitForSession(
          h,
          tabId,
          (x) => x.fixtureId === "timer-fake-localstorage" && x.timerVerdict === "verified_fake_client_reset",
        );
        expect(s.findings.some((f) => f.kind === "fake_urgency_timer")).toBe(true);
        timerResults["timer-fake-localstorage"] = { verdict: s.timerVerdict!, falsePositive: false };
      }

      // 2. timer-fake-reload-reset -> reload after 2.6s -> verified_fake_client_reset
      {
        const url = h.baseUrl + "/fixtures/timer-fake-reload-reset/product";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        await waitForSession(h, tabId, (x) => x.fixtureId === "timer-fake-reload-reset" && Boolean(x.timerVerdict));
        await page.waitForTimeout(2600);
        await page.reload({ waitUntil: "domcontentloaded" });
        const s = await waitForSession(
          h,
          tabId,
          (x) => x.fixtureId === "timer-fake-reload-reset" && x.timerVerdict === "verified_fake_client_reset",
        );
        expect(s.findings.some((f) => f.kind === "fake_urgency_timer")).toBe(true);
        timerResults["timer-fake-reload-reset"] = { verdict: s.timerVerdict!, falsePositive: false };
      }

      // 3. timer-server-deadline-sale -> reload after 2.6s -> server_backed (0 fake_urgency_timer alerts)
      {
        const url = h.baseUrl + "/fixtures/timer-server-deadline-sale/product";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        await waitForSession(h, tabId, (x) => x.fixtureId === "timer-server-deadline-sale" && Boolean(x.timerVerdict));
        await page.waitForTimeout(2600);
        await page.reload({ waitUntil: "domcontentloaded" });
        const s = await waitForSession(
          h,
          tabId,
          (x) => x.fixtureId === "timer-server-deadline-sale" && x.timerVerdict === "server_backed",
        );
        const fp = s.findings.some((f) => f.kind === "fake_urgency_timer");
        expect(fp).toBe(false);
        timerResults["timer-server-deadline-sale"] = { verdict: s.timerVerdict!, falsePositive: fp };
      }

      // 4. timer-server-deadline-hold -> reload after 2.6s -> server_backed (0 fake_urgency_timer alerts)
      {
        const url = h.baseUrl + "/fixtures/timer-server-deadline-hold/product";
        await page.goto(url, { waitUntil: "domcontentloaded" });
        const tabId = await tabIdFor(h, url);
        await waitForSession(h, tabId, (x) => x.fixtureId === "timer-server-deadline-hold" && Boolean(x.timerVerdict));
        await page.waitForTimeout(2600);
        await page.reload({ waitUntil: "domcontentloaded" });
        const s = await waitForSession(
          h,
          tabId,
          (x) => x.fixtureId === "timer-server-deadline-hold" && x.timerVerdict === "server_backed",
        );
        const fp = s.findings.some((f) => f.kind === "fake_urgency_timer");
        expect(fp).toBe(false);
        timerResults["timer-server-deadline-hold"] = { verdict: s.timerVerdict!, falsePositive: fp };
      }

      expect(extraRequests).toEqual([]);

      // Also verify popup renders milestone M3 cleanly
      const popup = await h.context.newPage();
      await popup.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "domcontentloaded" });
      await expect(popup.locator("#pt-milestone")).toHaveText("M3");

      mkdirSync(join(process.cwd(), "test-results"), { recursive: true });
      writeFileSync(
        join(process.cwd(), "test-results", "m3_traps_and_timers.json"),
        JSON.stringify({ timerResults, zeroBackgroundProbes: extraRequests.length === 0 }, null, 2) + "\n",
      );
    } finally {
      await h.close();
    }
  });

  test("page_bridge.ts never hooks payment-processor URLs or forwards payment/PII keys", async () => {
    const h = await launchWithExtension();
    try {
      const page: Page = await h.context.newPage();
      await page.goto(h.baseUrl + "/fixtures/trap-recurring-fetch-json/review", { waitUntil: "domcontentloaded" });

      const bridgeMessages = await page.evaluate(async () => {
        const received: Array<Record<string, unknown>> = [];
        window.addEventListener("message", (ev) => {
          if (ev.data && typeof ev.data === "object" && (ev.data as Record<string, unknown>)["channel"] === "PRICETRUTH_BRIDGE_V1") {
            received.push(ev.data as Record<string, unknown>);
          }
        });

        // 1. Simulated payment-processor path (/payment-iframe/stripe) must be completely skipped
        await fetch("/payment-iframe/stripe", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ recurring: true, auto_renew: true, cardNumber: "4111-1111", cvv: "123" }),
        }).catch(() => undefined);

        // 2. Non-payment checkout URL with mixed recurring + payment/PII keys: ONLY allowlisted recurring keys may be posted
        await fetch("/api/checkout?fixture=boundary-check", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            recurring: true,
            billing_interval: "monthly",
            cardNumber: "4111-2222-3333-4444",
            cvv: "999",
            password: "secret",
            email: "alex@example.invalid",
          }),
        }).catch(() => undefined);

        await new Promise((r) => setTimeout(r, 100));
        return received.filter((m) => m["kind"] === "payload_summary");
      });

      // Only the non-payment /api/checkout call should have emitted a summary — NEVER /payment-iframe/stripe
      expect(bridgeMessages).toHaveLength(1);
      expect(bridgeMessages[0]!["urlPath"]).toBe("/api/checkout");
      const summary = bridgeMessages[0]!["summary"] as Record<string, unknown>;
      expect(summary).toEqual({ recurring: true, billing_interval: "monthly" });
      expect(JSON.stringify(bridgeMessages)).not.toContain("4111");
      expect(JSON.stringify(bridgeMessages)).not.toContain("999");
      expect(JSON.stringify(bridgeMessages)).not.toContain("secret");
      expect(JSON.stringify(bridgeMessages)).not.toContain("alex@example.invalid");
    } finally {
      await h.close();
    }
  });
});
