/** PriceTruth popup - Milestone 1 status view. Uses chrome.runtime messaging only; no network. */
import type { ExtensionStatus } from "../shared/types";

function set(id: string, text: string): void {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

async function render(): Promise<void> {
  try {
    const status = (await chrome.runtime.sendMessage({ type: "PT_GET_STATUS" })) as ExtensionStatus | undefined;
    if (!status) {
      set("pt-status", "Unavailable");
      return;
    }
    set("pt-status", "Active (local only)");
    set("pt-version", status.version);
    set("pt-milestone", status.milestone);
    set("pt-tabs", String(status.activeTabs.length));
  } catch {
    set("pt-status", "Service worker unavailable");
  }
}

void render();
