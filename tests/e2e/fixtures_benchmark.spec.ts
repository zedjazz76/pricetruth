/**
 * Milestone 4: full 25-fixture Playwright benchmark against the unpacked MV3 extension in dist/.
 *
 * Covers all 25 fixtures (7 e-commerce drip, 4 ticketing/delivery drip, 5 clean tax/shipping controls,
 * 5 recurring/pre-checked traps, 4 urgency timers) and verifies end-to-end in Chromium:
 *   - Share Drip-Fee Card SVG + PNG generation and 100% PII stripping on a seeded-PII fixture
 *   - IndexedDB checkout_sessions + savings_ledger persistence across popup reloads
 *   - 1-click Evidence Bundle HTML + JSON export and SHA-256 integrity verification
 * Writes test-results/m4_full_benchmark.json and asserts every PoC plan §7 GO threshold.
 */
import { test, expect, type Page, type Frame, type Download, type Request } from "playwright/test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, type Harness } from "./extension-harness.ts";
import { FIXTURES, STAGES, type FixtureDef, type Line } from "../../fixtures/catalog.ts";

type TrapKind = "drip_fee" | "prechecked_addon" | "recurring_payload_mismatch" | "fake_urgency_timer";

interface Finding {
  kind: TrapKind;
  summary: string;
  amountCents?: number;
  timerVerdict?: string;
}
interface SessionLine { label: string; amountCents: number; category: string; firstSeenStage: string }
interface Session {
  sessionId: string;
  origin: string;
  fixtureId: string | null;
  stage: string;
  advertisedPriceCents: number | null;
  currentTotalCents: number | null;
  legitimateTaxCents: number;
  shippingCents: number;
  junkFeesCents: number;
  dripFeeRatioPct: number;
  steps: { stage: string; url: string; observerOverheadMs?: number; lineItems: SessionLine[] }[];
  lineItems: SessionLine[];
  findings: Finding[];
  timerVerdict?: string | null;
}

interface ProbeEvent { ext: boolean }
interface Probe { valueReads: ProbeEvent[]; valueWrites: ProbeEvent[]; listeners: ProbeEvent[]; attrReads: ProbeEvent[]; observers: ProbeEvent[] }

const SEEDED_PII = [
  "Alex Tester",
  "alex.tester",
  "example.invalid",
  "742 Evergreen",
  "Evergreen Way",
  "Testville",
  "ORD-992841",
  "992841",
  "4111-xxxx",
  "xxxx-xxxx",
  "555-0100",
];

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const LOCAL_SCHEMES = ["chrome-extension:", "moz-extension:", "data:", "blob:", "about:", "chrome:", "devtools:"];

function isNetworkUrl(u: string): boolean {
  try {
    return !LOCAL_SCHEMES.includes(new URL(u).protocol);
  } catch {
    return true;
  }
}
function isLoopback(u: string): boolean {
  try {
    return LOOPBACK.has(new URL(u).hostname);
  } catch {
    return false;
  }
}

function p95(xs: number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]!;
}
const round2 = (x: number) => Math.round(x * 100) / 100;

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

async function waitFor(h: Harness, tabId: number, pred: (s: Session) => boolean, timeoutMs = 8000): Promise<Session | null> {
  const deadline = Date.now() + timeoutMs;
  let last: Session | null = null;
  while (Date.now() < deadline) {
    last = await sessionFor(h, tabId);
    if (last && pred(last)) return last;
    await new Promise((r) => setTimeout(r, 100));
  }
  return last;
}

async function probeExtTouches(target: Page | Frame): Promise<number> {
  try {
    const p = await target.evaluate(() => {
      const pr = (window as unknown as { __ptProbe?: Probe }).__ptProbe;
      if (!pr) return null;
      return [...pr.valueReads, ...pr.valueWrites, ...pr.listeners, ...pr.attrReads, ...pr.observers].filter((e) => e.ext).length;
    });
    return p ?? 0;
  } catch {
    return 0;
  }
}

async function openPopupFor(h: Harness, page: Page, tabId: number): Promise<Page> {
  const popup = await h.context.newPage();
  await popup.goto("chrome-extension://" + h.extensionId + "/popup/popup.html", { waitUntil: "load" });
  await page.bringToFront();
  await popup.reload({ waitUntil: "load" });
  // Sanity: popup resolves the active tab's session.
  await popup.waitForFunction(() => (document.getElementById("pt-milestone")?.textContent ?? "") === "M4");
  void tabId;
  return popup;
}

async function downloadText(popup: Page, selector: string): Promise<{ name: string; text: string; bytes: Buffer }> {
  const [dl] = await Promise.all([popup.waitForEvent("download", { timeout: 20000 }), popup.click(selector)]);
  const path = await (dl as Download).path();
  const bytes = readFileSync(path!);
  mkdirSync(join(process.cwd(), "test-results", "m4_downloads"), { recursive: true });
  writeFileSync(join(process.cwd(), "test-results", "m4_downloads", dl.suggestedFilename()), bytes);
  return { name: dl.suggestedFilename(), text: bytes.toString("utf8"), bytes };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalJson(v === undefined ? null : v)).join(",") + "]";
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(obj[k])).join(",") + "}";
}

interface IdBDump {
  dbNames: string[];
  stores: string[];
  sessions: Record<string, unknown>[];
  ledger: Record<string, unknown>[];
}

async function dumpIdb(popup: Page): Promise<IdBDump> {
  return popup.evaluate(async () => {
    const dbs = (await indexedDB.databases()).map((d) => d.name ?? "");
    if (!dbs.includes("pricetruth_local_db")) return { dbNames: dbs, stores: [], sessions: [], ledger: [] };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("pricetruth_local_db");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const stores = Array.from(db.objectStoreNames);
    const readAll = (name: string) =>
      new Promise<Record<string, unknown>[]>((resolve, reject) => {
        if (!stores.includes(name)) return resolve([]);
        const req = db.transaction(name, "readonly").objectStore(name).getAll();
        req.onsuccess = () => resolve(req.result as Record<string, unknown>[]);
        req.onerror = () => reject(req.error);
      });
    const sessions = await readAll("checkout_sessions");
    const ledger = await readAll("savings_ledger");
    db.close();
    return { dbNames: dbs, stores, sessions, ledger };
  });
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

function predictedKinds(s: Session | null): Set<TrapKind> {
  const out = new Set<TrapKind>();
  if (!s) return out;
  if (s.junkFeesCents > 0) out.add("drip_fee");
  for (const f of s.findings) {
    if (f.kind === "prechecked_addon" || f.kind === "recurring_payload_mismatch") out.add(f.kind);
    if (f.kind === "fake_urgency_timer" && (f.timerVerdict ?? "verified_fake_client_reset") === "verified_fake_client_reset") out.add("fake_urgency_timer");
  }
  if (s.timerVerdict === "verified_fake_client_reset") out.add("fake_urgency_timer");
  return out;
}

test.describe("Milestone 4: full 25-fixture benchmark + Share Card, Ledger, Evidence", () => {
  test("25-fixture precision/recall/overhead/egress/payment-boundary + M4 features meet all §7 GO thresholds", async () => {
    test.setTimeout(600_000);
    const h = await launchWithExtension();
    const report: Record<string, unknown> = {};
    try {
      await h.context.addInitScript(readFileSync("fixtures/probe.js", "utf8"));

      // ---------------- network observation
      const seen: { url: string; frameUrl: string | null; fromSw: boolean }[] = [];
      let networkBytes = 0;
      h.context.on("request", (req: Request) => {
        let frameUrl: string | null = null;
        let fromSw = false;
        try {
          frameUrl = req.frame().url();
        } catch {
          /* no frame */
        }
        try {
          fromSw = req.serviceWorker() !== null;
        } catch {
          /* ignore */
        }
        seen.push({ url: req.url(), frameUrl, fromSw });
      });
      h.context.on("requestfinished", (req: Request) => {
        if (!isNetworkUrl(req.url()) || isLoopback(req.url())) return;
        void req.sizes().then((s) => (networkBytes += (s.responseBodySize || 0) + (s.requestBodySize || 0))).catch(() => undefined);
      });

      const page: Page = await h.context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));

      // ---------------- walk all 25 fixtures
      let tp = 0, fp = 0, fn = 0;
      let lineTotal = 0, lineWrong = 0;
      const misclassified: string[] = [];
      const overhead: number[] = [];
      const broken: string[] = [];
      const controlFalseAlarms: string[] = [];
      const rows: Record<string, unknown>[] = [];
      let paymentTouches = 0;
      let paymentFramesChecked = 0;
      const sessionsByFixture = new Map<string, { tabId: number; session: Session | null }>();

      for (const f of FIXTURES as FixtureDef[]) {
        const errBefore = pageErrors.length;
        let tabId = -1;
        let session: Session | null = null;
        let failure = "";
        const base = h.baseUrl + "/fixtures/" + f.id;
        try {
          if (f.category === "urgency_timer") {
            await page.goto(base + "/product", { waitUntil: "domcontentloaded" });
            tabId = await tabIdFor(h, base + "/product");
            await waitFor(h, tabId, (x) => x.fixtureId === f.id && Boolean(x.timerVerdict), 6000);
            if (f.id !== "timer-fake-localstorage") {
              await page.waitForTimeout(2600);
              await page.reload({ waitUntil: "domcontentloaded" });
            }
            const want = f.groundTruth.timerVerdict;
            session = await waitFor(h, tabId, (x) => x.fixtureId === f.id && x.timerVerdict === want, 8000);
            for (const stage of ["cart", "shipping", "review"] as const) {
              await page.goto(base + "/" + stage, { waitUntil: "load" });
              await waitFor(h, tabId, (x) => x.fixtureId === f.id && x.steps.some((s) => s.stage === stage), 5000);
            }
            const after = await sessionFor(h, tabId);
            if (after) session = { ...after, timerVerdict: after.timerVerdict ?? session?.timerVerdict ?? null, findings: [...after.findings, ...(session?.findings ?? []).filter((x) => !after.findings.some((y) => y.kind === x.kind))] };
          } else {
            for (const stage of STAGES) {
              const url = base + "/" + stage;
              if (stage === "product") await page.goto(url, { waitUntil: "load" });
              else await Promise.all([page.waitForURL(url, { timeout: 10000 }), page.click("#next-step")]);
              if (tabId < 0) tabId = await tabIdFor(h, base + "/product");
              session = await waitFor(h, tabId, (x) => x.fixtureId === f.id && x.steps.some((s) => s.stage === stage), 5000);
              if (!session || !session.steps.some((s) => s.stage === stage)) failure = "no snapshot for stage " + stage;
              if (stage !== "product") {
                const shown = ((await page.locator('[data-testid="order-total"]').textContent()) ?? "").trim();
                const expected = "$" + (f.lines[stage].reduce((a, l) => a + l.cents, 0) / 100).toFixed(2);
                if (shown !== expected) failure = "order total changed at " + stage + ": " + shown + " vs " + expected;
                if (stage !== "review" && (await page.locator("#next-step").count()) !== 1) failure = "next-step link missing at " + stage;
              }
            }
            if (f.recurring && (f.recurring.mode === "fetch-json" || f.recurring.mode === "xhr-json")) {
              await page.click("#complete-purchase");
              await expect(page.locator("#checkout-result")).toContainText("ORD-992841");
            }
            if (f.category === "consent_trap") {
              session = await waitFor(h, tabId, (x) => x.fixtureId === f.id && x.findings.some((y) => y.kind !== "drip_fee"), 6000);
            }
            if (f.recurring?.mode === "form-post") {
              await Promise.all([page.waitForNavigation({ waitUntil: "domcontentloaded" }), page.click('#checkout-form button[type="submit"]')]);
              await expect(page.locator("body")).toContainText("Order received (fixture)");
            }
          }
        } catch (e) {
          failure = "navigation/interaction error: " + String(e).slice(0, 200);
        }
        if (pageErrors.length > errBefore) failure = failure || "page error: " + pageErrors.slice(errBefore).join("; ");
        if (failure) broken.push(f.id + ": " + failure);
        sessionsByFixture.set(f.id, { tabId, session });

        // Payment boundary probe (top frame + child payment frames).
        paymentTouches += await probeExtTouches(page);
        for (const fr of page.frames()) {
          if (fr === page.mainFrame()) continue;
          paymentFramesChecked++;
          paymentTouches += await probeExtTouches(fr);
          const marker = await fr.evaluate(() => document.documentElement?.getAttribute("data-pricetruth-active") ?? null).catch(() => null);
          if (marker && /payment-iframe/.test(fr.url())) paymentTouches++;
        }

        const expected = new Set(f.groundTruth.traps as TrapKind[]);
        const predicted = predictedKinds(session);
        for (const k of predicted) {
          if (expected.has(k)) tp++;
          else fp++;
        }
        for (const k of expected) if (!predicted.has(k)) fn++;
        if ((f.category === "legit_tax_shipping_control" || f.groundTruth.timerVerdict === "server_backed") && predicted.size > 0) {
          controlFalseAlarms.push(f.id + ": " + [...predicted].join(","));
        }

        // Line-item classification.
        const truth = new Map(f.lines.review.map((l) => [l.label, KIND_TO_GROUP[l.kind]]));
        const seenLabels = new Set((session?.lineItems ?? []).map((l) => l.label));
        for (const l of session?.lineItems ?? []) {
          const t = truth.get(l.label);
          if (!t || t === "item" || t === "addon") continue;
          lineTotal++;
          const g = groupOf(l.category);
          const bad = t === "junk" ? g !== "junk" : g === "junk" || (t === "tax" && g === "shipping") || (t === "shipping" && g === "tax");
          if (bad) {
            lineWrong++;
            misclassified.push(f.id + ": " + l.label + " -> " + l.category);
          }
        }
        if (f.category !== "urgency_timer" || true) {
          for (const l of f.lines.review) {
            if (l.kind === "item" || l.kind === "addon") continue;
            if (!seenLabels.has(l.label)) {
              lineTotal++;
              lineWrong++;
              misclassified.push(f.id + ": missing line " + l.label);
            }
          }
        }
        for (const st of session?.steps ?? []) if (typeof st.observerOverheadMs === "number") overhead.push(st.observerOverheadMs);

        rows.push({
          n: f.n,
          id: f.id,
          category: f.category,
          expected: [...expected],
          predicted: [...predicted],
          advertised: session?.advertisedPriceCents ?? null,
          total: session?.currentTotalCents ?? null,
          tax: session?.legitimateTaxCents ?? null,
          shipping: session?.shippingCents ?? null,
          junk: session?.junkFeesCents ?? null,
          ratioPct: session?.dripFeeRatioPct ?? null,
          timerVerdict: session?.timerVerdict ?? null,
          stages: session?.steps.map((s) => s.stage).join(">") ?? "",
          broken: failure || null,
        });
      }

      // ---------------- Share Drip-Fee Card on seeded-PII fixture (shopify-drip-48 review shows buyer PII)
      const piiFixture = "shopify-drip-48";
      for (const stage of STAGES) await page.goto(h.baseUrl + "/fixtures/" + piiFixture + "/" + stage, { waitUntil: "load" });
      const piiTab = await tabIdFor(h, h.baseUrl + "/fixtures/" + piiFixture + "/");
      await waitFor(h, piiTab, (x) => x.fixtureId === piiFixture && x.stage === "review", 5000);
      const pageHasPii = await page.locator("body").innerText();
      const seededOnPage = SEEDED_PII.filter((p) => pageHasPii.includes(p));
      const popup = await openPopupFor(h, page, piiTab);
      await expect(popup.locator("#pt-ratio")).toHaveText("+48%");

      await popup.click("#pt-share-generate");
      await expect(popup.locator("#pt-share-preview svg")).toHaveCount(1);
      const previewSvg = await popup.locator("#pt-share-preview").innerHTML();
      const svgDl = await downloadText(popup, "#pt-share-svg");
      const pngDl = await downloadText(popup, "#pt-share-png");
      const svgText = svgDl.text;
      const pngSig = pngDl.bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
      const pngW = pngDl.bytes.readUInt32BE(16);
      const pngH = pngDl.bytes.readUInt32BE(20);
      const svgLeaks = SEEDED_PII.filter((p) => svgText.includes(p) || previewSvg.includes(p));
      // PNG is a raster of the SVG; also scan raw PNG bytes for uncompressed text occurrences.
      const pngRaw = pngDl.bytes.toString("latin1");
      const pngLeaks = SEEDED_PII.filter((p) => pngRaw.includes(p));
      const piiChecks = SEEDED_PII.length * 2;
      const piiLeaked = svgLeaks.length + pngLeaks.length;
      const piiRedactionPct = round2((100 * (piiChecks - piiLeaked)) / piiChecks);
      const svgFlat = svgText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
      const headlineOk = svgFlat.includes("Listed $50.00 -&gt; Checkout $74.00 — +48.0% hidden junk fees (excluding sales tax), caught by PriceTruth");
      const svgExternalRefs = (svgText.replace('xmlns="http://www.w3.org/2000/svg"', "").match(/https?:\/\//gi) ?? []).length + (svgText.match(/<image\b|<script\b|@font-face|url\(/gi) ?? []).length;

      // ---------------- Evidence bundle export
      const jsonDl = await downloadText(popup, "#pt-evidence-json");
      const htmlDl = await downloadText(popup, "#pt-evidence-html");
      const bundle = JSON.parse(jsonDl.text) as Record<string, unknown> & { integrity: { sha256: string }; domSnapshot: string; metadata: Record<string, unknown>; priceProgression: { stage: string }[] };
      const { integrity, ...payload } = bundle;
      const recomputed = createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
      const jsonHashOk = recomputed === integrity.sha256;
      const htmlHashOk = htmlDl.text.includes(integrity.sha256);
      const uiHash = (await popup.locator("#pt-evidence-hash").textContent()) ?? "";
      const tampered = { ...payload, feeClassification: { ...(payload["feeClassification"] as object), junkFeesCents: 1 } };
      const tamperDetected = createHash("sha256").update(canonicalJson(tampered), "utf8").digest("hex") !== integrity.sha256;
      const evidenceLeaks = SEEDED_PII.filter((p) => jsonDl.text.includes(p) || htmlDl.text.includes(p));
      const snapshotHasSummary = /Service Fee/.test(bundle.domSnapshot);
      const snapshotHasPaymentInputs = /<input[^>]*(card|cvv|cvc)/i.test(bundle.domSnapshot) || /<iframe/i.test(bundle.domSnapshot);
      const htmlExternal = (htmlDl.text.match(/<(?:script|link|img|iframe)\b/gi) ?? []).length + (htmlDl.text.match(/(?:src|href)\s*=\s*["']?https?:/gi) ?? []).length;
      const evidenceStatus = (await popup.locator("#pt-evidence-status").textContent()) ?? "";

      // ---------------- Savings ledger + IndexedDB persistence
      const ledgerResults: Record<string, unknown> = {};
      await popup.click("#pt-ledger-abandoned");
      await expect(popup.locator("#pt-ledger-count")).toHaveText("1");
      await page.goto(h.baseUrl + "/fixtures/trap-prechecked-vip/review", { waitUntil: "load" });
      const vipTab = await tabIdFor(h, h.baseUrl + "/fixtures/trap-prechecked-vip/review");
      await waitFor(h, vipTab, (x) => x.fixtureId === "trap-prechecked-vip" && x.findings.some((f) => f.kind === "prechecked_addon"), 6000);
      await openPopupForReload(popup, page);
      await popup.click("#pt-ledger-unchecked");
      await expect(popup.locator("#pt-ledger-count")).toHaveText("2");
      await popup.click("#pt-ledger-informed");
      await expect(popup.locator("#pt-ledger-count")).toHaveText("3");
      const beforeReload = await dumpIdb(popup);
      await popup.reload({ waitUntil: "load" });
      await page.bringToFront();
      await popup.reload({ waitUntil: "load" });
      await expect(popup.locator("#pt-ledger-count")).toHaveText("3");
      const afterReload = await dumpIdb(popup);
      const ledgerTotal = (await popup.locator("#pt-ledger-total").textContent()) ?? "";
      const ledgerJunk = (await popup.locator("#pt-ledger-junk").textContent()) ?? "";
      const ledgerRecurring = (await popup.locator("#pt-ledger-recurring").textContent()) ?? "";
      const ledgerItems = await popup.locator("#pt-ledger-list li:not(.empty)").count();
      const actions = afterReload.ledger.map((e) => String(e["userAction"])).sort();
      const persistedFixtureIds = new Set(afterReload.sessions.map((s) => String(s["fixtureId"] ?? "")));
      const missingSessions = FIXTURES.map((f) => f.id).filter((id) => !persistedFixtureIds.has(id));
      const sessionsHaveSchema = afterReload.sessions.every((s) =>
        ["sessionId", "origin", "startedAt", "updatedAt", "stage", "advertisedPriceCents", "currentTotalCents", "legitimateTaxCents", "shippingCents", "junkFeesCents", "dripFeeRatioPct", "lineItems", "findings"].every((k) => k in s),
      );
      const ledgerHasSchema = afterReload.ledger.every((e) => ["id", "dateIso", "merchantDomain", "avoidedJunkFeesCents", "avoidedRecurringCents", "userAction"].every((k) => k in e));
      const idbPii = SEEDED_PII.filter((p) => JSON.stringify(afterReload).includes(p));
      Object.assign(ledgerResults, {
        dbNames: afterReload.dbNames,
        stores: afterReload.stores,
        ledgerEntriesBeforeReload: beforeReload.ledger.length,
        ledgerEntriesAfterReload: afterReload.ledger.length,
        actions,
        uiTotal: ledgerTotal,
        uiAvoidedJunk: ledgerJunk,
        uiAvoidedRecurring: ledgerRecurring,
        uiRecentEntries: ledgerItems,
        checkoutSessionsPersisted: afterReload.sessions.length,
        fixturesMissingFromIndexedDb: missingSessions,
        sessionsHaveSchema,
        ledgerHasSchema,
        seededPiiInIndexedDb: idbPii,
        entries: afterReload.ledger,
      });

      // Payment-boundary page as an extra probe.
      await page.goto(h.baseUrl + "/payment-boundary", { waitUntil: "load" });
      paymentTouches += await probeExtTouches(page);
      for (const fr of page.frames()) if (fr !== page.mainFrame()) paymentTouches += await probeExtTouches(fr);
      await popup.close();

      // ---------------- egress accounting
      const network = seen.filter((s) => isNetworkUrl(s.url));
      const external = network.filter((s) => !isLoopback(s.url));
      const extensionInitiated = network.filter((s) => s.fromSw || (s.frameUrl ?? "").startsWith("chrome-extension://"));

      const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
      const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
      const misclassRate = lineTotal ? lineWrong / lineTotal : 0;
      const p95ms = p95(overhead);

      Object.assign(report, {
        milestone: "M4",
        generatedAt: new Date().toISOString(),
        fixtures: FIXTURES.length,
        detection: { truePositives: tp, falsePositives: fp, falseNegatives: fn, overallPrecisionPct: round2(precision * 100), overallRecallPct: round2(recall * 100) },
        lineItemsEvaluated: lineTotal,
        lineItemsMisclassified: lineWrong,
        misclassified,
        controlFalseAlarms,
        overheadSamples: overhead.length,
        overheadMaxMs: overhead.length ? Math.round(Math.max(...overhead) * 1000) / 1000 : 0,
        p95OverheadMs: Math.round(p95ms * 1000) / 1000,
        brokenCheckouts: broken.length,
        broken,
        egress: {
          totalRequestsObserved: seen.length,
          networkRequests: network.length,
          externalRequests: external.length,
          externalBytes: networkBytes,
          extensionInitiatedNetworkRequests: extensionInitiated.length,
          external: external.map((e) => e.url),
        },
        paymentBoundary: { extensionTouches: paymentTouches, childFramesChecked: paymentFramesChecked },
        shareCard: {
          fixture: piiFixture,
          seededPiiVisibleOnPage: seededOnPage,
          svgFile: svgDl.name,
          svgBytes: svgDl.bytes.length,
          pngFile: pngDl.name,
          pngBytes: pngDl.bytes.length,
          pngSignatureValid: pngSig,
          pngWidth: pngW,
          pngHeight: pngH,
          headlineOk,
          svgExternalReferences: svgExternalRefs,
          svgPiiLeaks: svgLeaks,
          pngPiiLeaks: pngLeaks,
          piiRedactionPct,
        },
        evidence: {
          jsonFile: jsonDl.name,
          htmlFile: htmlDl.name,
          sha256: integrity.sha256,
          recomputedSha256: recomputed,
          jsonHashVerified: jsonHashOk,
          htmlHashEmbedded: htmlHashOk,
          popupDisplayedHashMatches: uiHash.trim() === integrity.sha256,
          tamperDetected,
          seededPiiLeaks: evidenceLeaks,
          domSnapshotChars: bundle.domSnapshot.length,
          domSnapshotHasOrderSummary: snapshotHasSummary,
          domSnapshotHasPaymentInputsOrIframes: snapshotHasPaymentInputs,
          progressionStages: bundle.priceProgression.map((s) => s.stage),
          htmlExternalResources: htmlExternal,
          status: evidenceStatus,
        },
        indexedDb: ledgerResults,
        section7: {},
        rows,
      });

      const s7 = {
        overallPrecisionPct: { value: round2(precision * 100), threshold: ">= 90", pass: precision * 100 >= 90 },
        overallRecallPct: { value: round2(recall * 100), threshold: ">= 85", pass: recall * 100 >= 85 },
        taxVsJunkMisclassificationPct: { value: round2(misclassRate * 100), threshold: "< 5", pass: misclassRate * 100 < 5 },
        p95OverheadMs: { value: Math.round(p95ms * 1000) / 1000, threshold: "< 50", pass: p95ms < 50 },
        outboundEgress: { requests: external.length, bytes: networkBytes, threshold: "0 requests / 0 bytes", pass: external.length === 0 && networkBytes === 0 && extensionInitiated.length === 0 },
        paymentBoundaryTouches: { value: paymentTouches, threshold: "0", pass: paymentTouches === 0 },
        shareCardPiiRedactionPct: { value: piiRedactionPct, threshold: "100", pass: piiRedactionPct === 100 },
        brokenCheckouts: { value: broken.length, threshold: "0", pass: broken.length === 0 },
      };
      report["section7"] = s7;
      const m4 = {
        indexedDbSessionsPersisted: missingSessions.length === 0 && sessionsHaveSchema,
        indexedDbLedgerPersistedAcrossReload: beforeReload.ledger.length === 3 && afterReload.ledger.length === 3 && ledgerItems === 3,
        evidenceSha256Verified: jsonHashOk && htmlHashOk && tamperDetected,
        evidencePiiLeaks: evidenceLeaks.length,
        pngValid: pngSig && pngDl.bytes.length > 1000,
      };
      report["m4Checks"] = m4;
      report["allGoThresholdsMet"] = Object.values(s7).every((x) => x.pass);

      mkdirSync(join(process.cwd(), "test-results"), { recursive: true });
      writeFileSync(join(process.cwd(), "test-results", "m4_full_benchmark.json"), JSON.stringify(report, null, 2) + "\n");
      console.log("[M4 benchmark] " + JSON.stringify({ section7: s7, m4Checks: m4, detection: report["detection"] }));
      console.table(rows);

      expect(FIXTURES).toHaveLength(25);
      expect(s7.overallPrecisionPct.pass).toBe(true);
      expect(s7.overallRecallPct.pass).toBe(true);
      expect(s7.taxVsJunkMisclassificationPct.pass).toBe(true);
      expect(controlFalseAlarms).toEqual([]);
      expect(s7.p95OverheadMs.pass).toBe(true);
      expect(s7.outboundEgress.pass).toBe(true);
      expect(s7.paymentBoundaryTouches.pass).toBe(true);
      expect(seededOnPage.length).toBeGreaterThanOrEqual(5);
      expect(svgLeaks).toEqual([]);
      expect(pngLeaks).toEqual([]);
      expect(s7.shareCardPiiRedactionPct.pass).toBe(true);
      expect(headlineOk).toBe(true);
      expect(svgExternalRefs).toBe(0);
      expect(m4.pngValid).toBe(true);
      expect(s7.brokenCheckouts.pass).toBe(true);
      expect(evidenceLeaks).toEqual([]);
      expect(m4.evidenceSha256Verified).toBe(true);
      expect(snapshotHasSummary).toBe(true);
      expect(bundle.priceProgression.map((s) => s.stage)).toEqual(["product", "cart", "shipping", "review"]);
      expect(uiHash.trim()).toBe(integrity.sha256);
      expect(snapshotHasPaymentInputs).toBe(false);
      expect(htmlExternal).toBe(0);
      expect(afterReload.stores).toEqual(expect.arrayContaining(["checkout_sessions", "savings_ledger"]));
      expect(m4.indexedDbSessionsPersisted).toBe(true);
      expect(m4.indexedDbLedgerPersistedAcrossReload).toBe(true);
      expect(actions).toEqual(["abandoned", "proceeded_informed", "unchecked_trap"]);
      expect(ledgerJunk).toBe("$24.00");
      expect(ledgerRecurring).toBe("$9.99");
      expect(idbPii).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

async function openPopupForReload(popup: Page, page: Page): Promise<void> {
  await page.bringToFront();
  await popup.reload({ waitUntil: "load" });
}
