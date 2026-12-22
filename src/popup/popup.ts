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
    renderSession(res?.session ?? null, res?.badge);
  } catch {
    renderSession(null, undefined);
  }
}

void render();
