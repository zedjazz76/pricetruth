/**
 * PriceTruth popup - status view + live Drip-Fee Ratio breakdown (Milestone 2).
 * Uses chrome.runtime messaging only; no network; renders with textContent only (no HTML injection).
 */
import type { BadgeState, CheckoutSession, ExtensionStatus, FeeCategory, TimerVerdict } from "../shared/types";

function set(id: string, text: string): void {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "\u2013";
  const sign = cents < 0 ? "-" : "";
  return sign + "$" + (Math.abs(cents) / 100).toFixed(2);
}

const CATEGORY_LABEL: Record<FeeCategory, string> = {
  item: "Item",
  statutory_tax: "Tax",
  statutory_deposit: "Deposit",
  shipping: "Shipping",
  discount: "Discount",
  junk_fee: "Junk fee",
  addon: "Add-on",
  subtotal: "Subtotal",
  total: "Total",
  unknown: "Item",
};

const STAGE_ORDER = ["product", "cart", "shipping", "review"];

const TIMER_VERDICT_LABEL: Record<TimerVerdict, { text: string; cls: string }> = {
  verified_fake_client_reset: { text: "Verified Fake (Client-Reset)", cls: "fake" },
  server_backed: { text: "Server-Backed", cls: "server" },
  indeterminate: { text: "Timer Indeterminate", cls: "indeterminate" },
};

function renderSession(session: CheckoutSession | null, badge: BadgeState | undefined): void {
  const ratio = document.getElementById("pt-ratio");
  if (!session) {
    if (ratio) {
      ratio.textContent = "\u2013";
      ratio.className = "ratio clean";
    }
    set("pt-session-note", "No checkout observed on this tab yet.");
    return;
  }
  const hasDrip = session.junkFeesCents > 0;
  const nonDripCount = session.findings.filter((f) => f.kind !== "drip_fee").length;
  const alert = badge?.alert ?? (hasDrip || nonDripCount > 0);
  if (ratio) {
    ratio.textContent = hasDrip ? "+" + session.dripFeeRatioPct + "%" : nonDripCount > 0 ? "!" : "0%";
    ratio.className = "ratio " + (hasDrip ? (session.dripFeeRatioPct >= 20 ? "bad" : "warn") : nonDripCount > 0 ? "bad" : "clean");
  }
  set(
    "pt-session-note",
    hasDrip
      ? "Junk drip fees detected: +" + money(session.junkFeesCents) + " over the advertised price."
      : nonDripCount > 0
        ? "Checkout trap alert: " + nonDripCount + " consent/urgency finding(s) detected."
        : "No junk drip fees detected (taxes, deposits and shipping excluded).",
  );
  const reached = STAGE_ORDER.indexOf(session.stage);
  const seen = new Set(session.steps.map((s) => s.stage as string));
  for (const li of Array.from(document.querySelectorAll<HTMLElement>("#pt-stages li"))) {
    const st = li.dataset["stage"] ?? "";
    li.className = st === session.stage ? "current" : seen.has(st) || STAGE_ORDER.indexOf(st) < reached ? "done" : "";
  }
  set("pt-advertised", money(session.advertisedPriceCents));
  set("pt-total", money(session.currentTotalCents));
  set("pt-tax", money(session.legitimateTaxCents));
  set("pt-shipping", money(session.shippingCents));
  set("pt-junk", money(session.junkFeesCents));

  const table = document.getElementById("pt-lines") as HTMLTableElement | null;
  const tbody = table?.querySelector("tbody");
  if (table && tbody) {
    tbody.replaceChildren();
    for (const l of session.lineItems) {
      const tr = document.createElement("tr");
      tr.className = "cat-" + l.category;
      for (const text of [l.label, money(l.amountCents), CATEGORY_LABEL[l.category] ?? l.category]) {
        const td = document.createElement("td");
        td.textContent = text;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.hidden = session.lineItems.length === 0;
  }

  const trapsSection = document.getElementById("pt-traps");
  const trapList = document.getElementById("pt-trap-list");
  const timerPill = document.getElementById("pt-timer-verdict");
  const nonDripFindings = session.findings.filter((f) => f.kind !== "drip_fee");
  if (trapsSection && trapList && timerPill) {
    trapList.replaceChildren();
    for (const f of nonDripFindings) {
      const li = document.createElement("li");
      li.className = "kind-" + f.kind;
      li.textContent = f.summary;
      trapList.appendChild(li);
    }
    if (session.timerVerdict) {
      const meta = TIMER_VERDICT_LABEL[session.timerVerdict];
      timerPill.textContent = meta.text;
      timerPill.className = "timer-pill " + meta.cls;
      timerPill.hidden = false;
    } else {
      timerPill.hidden = true;
    }
    trapsSection.hidden = nonDripFindings.length === 0 && !session.timerVerdict;
  }
}

async function render(): Promise<void> {
  try {
    const status = (await chrome.runtime.sendMessage({ type: "PT_GET_STATUS" })) as ExtensionStatus | undefined;
    if (!status) {
      set("pt-status", "Unavailable");
    } else {
      set("pt-status", "Active (local only)");
      set("pt-version", status.version);
      set("pt-milestone", status.milestone);
      set("pt-tabs", String(status.activeTabs.length));
    }
  } catch {
    set("pt-status", "Service worker unavailable");
  }
  try {
    const res = (await chrome.runtime.sendMessage({ type: "PT_GET_SESSION" })) as { session: CheckoutSession | null; badge?: BadgeState } | undefined;
    currentSession = res?.session ?? null;
    if (res && typeof (res as { tabId?: number | null }).tabId === "number") currentTabId = (res as { tabId?: number }).tabId ?? null;
    renderSession(res?.session ?? null, res?.badge);
  } catch {
    renderSession(null, undefined);
  }
}

void render();

// ======================================================================================
// Milestone 4: Share Drip-Fee Card, Savings Ledger (IndexedDB) and Evidence Bundle export.
// All work is local: SVG/PNG rendered in-page, files saved via blob: URLs, IndexedDB only.
// ======================================================================================
import type { SavingsLedgerEntry, SavingsUserAction } from "../shared/types";
import { renderShareCardPng, renderShareCardSvg, shareCardDataFromSession, buildHeadline } from "./share_card";
import { buildEvidenceBundle, evidenceFileStem, evidenceJsonString, renderEvidenceHtml, verifyEvidenceBundle } from "./evidence_export";
import { getSavingsSummary, listSavingsEntries, recordSavingsEntry, savingsForAction } from "../shared/storage";

let currentSession: CheckoutSession | null = null;
let currentTabId: number | null = null;
let currentSvg: string | null = null;
let currentPng: Blob | null = null;
/** Last evidence bundle + the session it was built from, so the HTML and JSON exports share one SHA-256. */
let cachedEvidence: { sessionId: string; updatedAt: number; bundle: Awaited<ReturnType<typeof buildEvidenceBundle>> } | null = null;

function button(id: string): HTMLButtonElement | null {
  return document.getElementById(id) as HTMLButtonElement | null;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

async function resolveSession(): Promise<CheckoutSession | null> {
  try {
    const res = (await chrome.runtime.sendMessage(
      currentTabId === null ? { type: "PT_GET_SESSION" } : { type: "PT_GET_SESSION", tabId: currentTabId },
    )) as { tabId: number | null; session: CheckoutSession | null } | undefined;
    if (res?.tabId !== undefined && res.tabId !== null) currentTabId = res.tabId;
    if (res?.session) currentSession = res.session;
  } catch {
    /* ignore */
  }
  return currentSession;
}

async function generateShareCard(): Promise<void> {
  const session = await resolveSession();
  if (!session) {
    set("pt-share-status", "No checkout observed on this tab yet.");
    return;
  }
  const data = shareCardDataFromSession(session);
  const svg = renderShareCardSvg(data);
  currentSvg = svg;
  currentPng = null;
  const preview = document.getElementById("pt-share-preview");
  if (preview) {
    // Parse as XML and import the node (no HTML string injection).
    const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
    preview.replaceChildren(document.importNode(doc.documentElement, true));
    preview.hidden = false;
  }
  try {
    currentPng = await renderShareCardPng(svg);
  } catch {
    currentPng = null;
  }
  const svgBtn = button("pt-share-svg");
  const pngBtn = button("pt-share-png");
  if (svgBtn) svgBtn.disabled = false;
  if (pngBtn) pngBtn.disabled = currentPng === null;
  set("pt-share-status", "Card generated locally. " + buildHeadline(data));
}

const ACTION_LABEL: Record<SavingsUserAction, string> = {
  abandoned: "Abandoned",
  unchecked_trap: "Unchecked trap",
  proceeded_informed: "Proceeded informed",
};

async function renderLedger(): Promise<void> {
  try {
    const [summary, entries] = await Promise.all([getSavingsSummary(), listSavingsEntries(5)]);
    set("pt-ledger-total", money(summary.totalAvoidedCents) + " saved");
    set("pt-ledger-junk", money(summary.totalAvoidedJunkFeesCents));
    set("pt-ledger-recurring", money(summary.totalAvoidedRecurringCents));
    set("pt-ledger-count", String(summary.entryCount));
    const list = document.getElementById("pt-ledger-list");
    if (list) {
      list.replaceChildren();
      for (const e of entries as SavingsLedgerEntry[]) {
        const li = document.createElement("li");
        li.dataset["action"] = e.userAction;
        li.textContent =
          e.dateIso.slice(0, 10) +
          " \u00b7 " +
          (e.merchantDomain || "unknown merchant") +
          " \u00b7 " +
          (ACTION_LABEL[e.userAction] ?? e.userAction) +
          " \u00b7 " +
          money(e.avoidedJunkFeesCents + e.avoidedRecurringCents);
        list.appendChild(li);
      }
      if (!entries.length) {
        const li = document.createElement("li");
        li.className = "empty";
        li.textContent = "No savings logged yet.";
        list.appendChild(li);
      }
    }
  } catch {
    set("pt-ledger-status", "Local ledger unavailable.");
  }
}

async function logAction(action: SavingsUserAction): Promise<void> {
  const session = await resolveSession();
  try {
    const amounts = savingsForAction(session, action);
    await recordSavingsEntry({ merchantDomain: session?.origin ?? "", userAction: action, ...amounts });
    set("pt-ledger-status", "Logged: " + ACTION_LABEL[action] + ".");
  } catch {
    set("pt-ledger-status", "Could not write to the local ledger.");
  }
  await renderLedger();
}

async function exportEvidence(kind: "html" | "json"): Promise<void> {
  const session = await resolveSession();
  if (!session) {
    set("pt-evidence-status", "No checkout observed on this tab yet.");
    return;
  }
  let snapshot = "";
  try {
    const res = (await chrome.runtime.sendMessage(
      currentTabId === null ? { type: "PT_GET_DOM_SNAPSHOT" } : { type: "PT_GET_DOM_SNAPSHOT", tabId: currentTabId },
    )) as { snapshot?: string } | undefined;
    snapshot = res?.snapshot ?? "";
  } catch {
    snapshot = "";
  }
  let version = "0.0.0";
  try {
    version = chrome.runtime.getManifest().version;
  } catch {
    /* ignore */
  }
  let bundle: Awaited<ReturnType<typeof buildEvidenceBundle>>;
  if (cachedEvidence && cachedEvidence.sessionId === session.sessionId && cachedEvidence.updatedAt === session.updatedAt) {
    bundle = cachedEvidence.bundle;
  } else {
    bundle = await buildEvidenceBundle({ session, domSnapshot: snapshot, extensionVersion: version });
    cachedEvidence = { sessionId: session.sessionId, updatedAt: session.updatedAt, bundle };
  }
  const check = await verifyEvidenceBundle(bundle);
  const stem = evidenceFileStem(bundle);
  if (kind === "json") downloadBlob(new Blob([evidenceJsonString(bundle)], { type: "application/json" }), stem + ".json");
  else downloadBlob(new Blob([renderEvidenceHtml(bundle)], { type: "text/html" }), stem + ".html");
  set("pt-evidence-hash", bundle.integrity.sha256);
  set(
    "pt-evidence-status",
    (kind === "json" ? "JSON bundle" : "HTML report") +
      " exported locally" +
      (snapshot ? " with sanitized DOM snapshot" : " (DOM snapshot unavailable)") +
      (check.valid ? " \u00b7 integrity verified" : " \u00b7 integrity check failed"),
  );
}

function wireM4(): void {
  button("pt-share-generate")?.addEventListener("click", () => void generateShareCard());
  button("pt-share-svg")?.addEventListener("click", () => {
    if (currentSvg) downloadBlob(new Blob([currentSvg], { type: "image/svg+xml" }), "pricetruth-drip-fee-card-" + stamp() + ".svg");
  });
  button("pt-share-png")?.addEventListener("click", () => {
    if (currentPng) downloadBlob(currentPng, "pricetruth-drip-fee-card-" + stamp() + ".png");
  });
  for (const id of ["pt-ledger-abandoned", "pt-ledger-unchecked", "pt-ledger-informed"]) {
    const b = button(id);
    b?.addEventListener("click", () => void logAction((b.dataset["action"] ?? "") as SavingsUserAction));
  }
  button("pt-evidence-html")?.addEventListener("click", () => void exportEvidence("html"));
  button("pt-evidence-json")?.addEventListener("click", () => void exportEvidence("json"));
  void renderLedger();
}

wireM4();
