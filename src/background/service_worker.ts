/**
 * PriceTruth MV3 service worker.
 * Milestone 1: liveness / status. Milestone 2: checkout funnel state machine coordinator + live Drip-Fee Ratio badge.
 * Local chrome.runtime / chrome.storage only. No fetch, no WebSocket, no external messaging.
 *
 * Persistence: per-tab sessions are written to chrome.storage.session (survives SW restarts within a browser
 * session) and mirrored to chrome.storage.local keyed by origin (survives browser restarts), so the advertised
 * price captured on the product page is never lost when the MV3 service worker is suspended.
 */
import type { CheckoutSession, ExtensionStatus, RuntimeMessage, StageSnapshot } from "../shared/types";
import { applySnapshot, applyTrapFindings, badgeFor } from "../shared/funnel_state";
import { isPaymentFrame } from "../shared/payment_boundary";
import { saveCheckoutSession, recordSavingsEntry, isSavingsUserAction, savingsForAction } from "../shared/storage";

const ACTIVE_KEY = "pt_active_tabs";
const TAB_PREFIX = "pt_session_tab_";
const ORIGIN_PREFIX = "pt_session_origin_";

async function readActive(): Promise<number[]> {
  try {
    const got = await chrome.storage.session.get(ACTIVE_KEY);
    const v = got[ACTIVE_KEY];
    return Array.isArray(v) ? (v as number[]) : [];
  } catch {
    return [];
  }
}

async function markTabActive(tabId: number): Promise<void> {
  const tabs = await readActive();
  if (!tabs.includes(tabId)) {
    tabs.push(tabId);
    await chrome.storage.session.set({ [ACTIVE_KEY]: tabs.slice(-50) });
  }
}

// ---------------------------------------------------------------- session persistence

async function loadTabSession(tabId: number): Promise<CheckoutSession | null> {
  const key = TAB_PREFIX + tabId;
  try {
    const s = await chrome.storage.session.get(key);
    if (s[key]) return s[key] as CheckoutSession;
  } catch {
    /* ignore */
  }
  try {
    const l = await chrome.storage.local.get(key);
    if (l[key]) return l[key] as CheckoutSession;
  } catch {
    /* ignore */
  }
  return null;
}

async function loadOriginSession(origin: string): Promise<CheckoutSession | null> {
  try {
    const l = await chrome.storage.local.get(ORIGIN_PREFIX + origin);
    return (l[ORIGIN_PREFIX + origin] as CheckoutSession | undefined) ?? null;
  } catch {
    return null;
  }
}

async function saveSession(tabId: number, s: CheckoutSession): Promise<void> {
  const key = TAB_PREFIX + tabId;
  try {
    await chrome.storage.session.set({ [key]: s });
  } catch {
    /* ignore */
  }
  try {
    await chrome.storage.local.set({ [key]: s, [ORIGIN_PREFIX + s.origin]: s });
  } catch {
    /* ignore */
  }
}

async function clearTabSession(tabId: number): Promise<void> {
  const key = TAB_PREFIX + tabId;
  try {
    await chrome.storage.session.remove(key);
  } catch {
    /* ignore */
  }
  try {
    await chrome.storage.local.remove(key);
  } catch {
    /* ignore */
  }
}

// Milestone 4: mirror every checkout session into the local IndexedDB ledger database.
async function persistToIndexedDb(s: CheckoutSession): Promise<void> {
  try {
    await saveCheckoutSession(s);
  } catch {
    /* IndexedDB unavailable - chrome.storage copy remains authoritative for the live badge */
  }
}

// ---------------------------------------------------------------- badge

async function updateBadge(tabId: number, s: CheckoutSession | null): Promise<void> {
  const b = badgeFor(s);
  try {
    await chrome.action.setBadgeText({ tabId, text: b.text });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: b.color });
    if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ tabId, color: "#ffffff" });
  } catch {
    /* tab may be gone */
  }
}

// ---------------------------------------------------------------- snapshot handling

// Serialize snapshot processing per tab so concurrent messages cannot interleave read-modify-write.
const chains = new Map<number, Promise<unknown>>();

function enqueue<T>(tabId: number, fn: () => Promise<T>): Promise<T> {
  const prev = chains.get(tabId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  chains.set(
    tabId,
    next.catch(() => undefined),
  );
  return next;
}

async function handleTrapFindings(
  tabId: number,
  msg: Extract<RuntimeMessage, { type: "PT_TRAP_FINDINGS" }>,
): Promise<CheckoutSession> {
  let prev = await loadTabSession(tabId);
  if (!prev) {
    const o = await loadOriginSession(msg.origin);
    if (o && o.origin === msg.origin && (!msg.fixtureId || !o.fixtureId || o.fixtureId === msg.fixtureId)) {
      prev = o;
    }
  }
  const next = applyTrapFindings(
    prev,
    {
      origin: msg.origin,
      path: msg.path,
      stage: msg.stage,
      fixtureId: msg.fixtureId,
      findings: msg.findings,
      timerVerdict: msg.timerVerdict,
      observedAt: Date.now(),
    },
    tabId,
  );
  await saveSession(tabId, next);
  await persistToIndexedDb(next);
  await updateBadge(tabId, next);
  return next;
}

async function handleSnapshot(tabId: number, snap: StageSnapshot): Promise<CheckoutSession> {
  let prev = await loadTabSession(tabId);
  if (!prev && snap.stage !== "product") {
    // Tab mapping lost (e.g. tab id changed): recover the origin's last session if it belongs to the same flow.
    const o = await loadOriginSession(snap.origin);
    if (o && o.origin === snap.origin && (!snap.fixtureId || !o.fixtureId || o.fixtureId === snap.fixtureId) && o.advertisedPriceCents !== null) {
      prev = o;
    }
  }
  const next = applySnapshot(prev, snap, tabId);
  await saveSession(tabId, next);
  await persistToIndexedDb(next);
  await updateBadge(tabId, next);
  return next;
}

function validSnapshot(s: unknown): s is StageSnapshot {
  if (!s || typeof s !== "object") return false;
  const x = s as Partial<StageSnapshot>;
  return typeof x.stage === "string" && ["product", "cart", "shipping", "review"].includes(x.stage) && typeof x.origin === "string" && Array.isArray(x.lines);
}

async function activeTabId(): Promise<number | null> {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return tabs[0]?.id ?? null;
  } catch {
    return null;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  // No remote calls on install.
});

chrome.runtime.onMessage.addListener((msg: RuntimeMessage, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "PT_CONTENT_ACTIVE") {
    if (sender.tab?.id !== undefined) void markTabActive(sender.tab.id);
    return false;
  }
  if (msg.type === "PT_STAGE_SNAPSHOT") {
    const tabId = sender.tab?.id;
    if (tabId === undefined || !sender.tab || !validSnapshot(msg.snapshot)) return false;
    if (sender.frameId !== 0) {
      if (!sender.url || !sender.tab.url || isPaymentFrame(sender.url)) return false;
      try {
        const fu = new URL(sender.url);
        const tu = new URL(sender.tab.url);
        if (fu.origin !== tu.origin || fu.origin !== msg.snapshot.origin) return false;
      } catch {
        return false;
      }
    }
    void enqueue(tabId, () => handleSnapshot(tabId, msg.snapshot));
    return false;
  }
  if (msg.type === "PT_TRAP_FINDINGS") {
    const tabId = sender.tab?.id;
    if (tabId === undefined || !sender.tab || sender.frameId !== 0 || !Array.isArray(msg.findings)) return false;
    void enqueue(tabId, () => handleTrapFindings(tabId, msg));
    return false;
  }
  if (msg.type === "PT_GET_SESSION") {
    void (async () => {
      const tabId = msg.tabId ?? (await activeTabId());
      const session = tabId === null ? null : await loadTabSession(tabId);
      sendResponse({ tabId, session, badge: badgeFor(session) });
    })();
    return true;
  }
  if (msg.type === "PT_GET_DOM_SNAPSHOT") {
    void (async () => {
      const tabId = msg.tabId ?? (await activeTabId());
      if (tabId === null) {
        sendResponse({ snapshot: "", url: "" });
        return;
      }
      try {
        const res = (await chrome.tabs.sendMessage(tabId, { type: "PT_CAPTURE_DOM" }, { frameId: 0 })) as { snapshot?: string; url?: string } | undefined;
        sendResponse({ snapshot: res?.snapshot ?? "", url: res?.url ?? "" });
      } catch {
        sendResponse({ snapshot: "", url: "" });
      }
    })();
    return true;
  }
  if (msg.type === "PT_RECORD_SAVINGS") {
    void (async () => {
      if (!isSavingsUserAction(msg.userAction)) {
        sendResponse({ ok: false, error: "invalid action" });
        return;
      }
      const tabId = msg.tabId ?? (await activeTabId());
      const session = tabId === null ? null : await loadTabSession(tabId);
      try {
        const amounts = savingsForAction(session, msg.userAction);
        const entry = await recordSavingsEntry({ merchantDomain: session?.origin ?? "", userAction: msg.userAction, ...amounts });
        sendResponse({ ok: true, entry });
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
    })();
    return true;
  }
  if (msg.type === "PT_GET_STATUS") {
    void readActive().then((activeTabs) => {
      const status: ExtensionStatus = {
        version: chrome.runtime.getManifest().version,
        milestone: "M4",
        zeroEgress: true,
        activeTabs,
      };
      sendResponse(status);
    });
    return true; // async response
  }
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void clearTabSession(tabId);
  void readActive().then((tabs) => {
    if (tabs.includes(tabId)) {
      return chrome.storage.session.set({ [ACTIVE_KEY]: tabs.filter((t) => t !== tabId) });
    }
    return undefined;
  });
});

// When a tab navigates to a different origin, reset its badge until the new page reports.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== "loading" || !changeInfo.url) return;
  void (async () => {
    const s = await loadTabSession(tabId);
    if (!s) return;
    try {
      if (new URL(changeInfo.url!).origin !== s.origin) await updateBadge(tabId, null);
    } catch {
      /* ignore */
    }
  })();
});
