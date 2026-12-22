/**
 * PriceTruth MV3 service worker - Milestone 1 coordinator stub.
 * Local chrome.runtime / chrome.storage.session only. No fetch, no WebSocket, no external messaging.
 */
import type { ExtensionStatus, RuntimeMessage } from "../shared/types";

const ACTIVE_KEY = "pt_active_tabs";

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

chrome.runtime.onInstalled.addListener(() => {
  // No remote calls on install. Nothing to do in M1.
});

chrome.runtime.onMessage.addListener((msg: RuntimeMessage, sender, sendResponse) => {
  if (!msg || typeof msg !== "object") return false;
  if (msg.type === "PT_CONTENT_ACTIVE") {
    if (sender.tab?.id !== undefined) void markTabActive(sender.tab.id);
    return false;
  }
  if (msg.type === "PT_GET_STATUS") {
    void readActive().then((activeTabs) => {
      const status: ExtensionStatus = {
        version: chrome.runtime.getManifest().version,
        milestone: "M1",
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
  void readActive().then((tabs) => {
    if (tabs.includes(tabId)) {
      return chrome.storage.session.set({ [ACTIVE_KEY]: tabs.filter((t) => t !== tabId) });
    }
    return undefined;
  });
});
