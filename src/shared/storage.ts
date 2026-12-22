/**
 * PriceTruth Milestone 4: local IndexedDB persistence (idb, ISC) for checkout sessions and the
 * savings ledger. PoC plan §4 Data Model. Everything stays in the extension's own IndexedDB
 * (pricetruth_local_db); nothing is ever transmitted.
 */
import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import type { CheckoutSession, SavingsLedgerEntry, SavingsUserAction } from "./types";
import { domainOnly, scrubPiiText } from "./pii_scrubber";

export const DB_NAME = "pricetruth_local_db";
export const DB_VERSION = 1;
export const STORE_SESSIONS = "checkout_sessions";
export const STORE_LEDGER = "savings_ledger";

interface PriceTruthDb extends DBSchema {
  checkout_sessions: {
    key: string;
    value: CheckoutSession;
    indexes: { by_updated: number; by_origin: string };
  };
  savings_ledger: {
    key: string;
    value: SavingsLedgerEntry;
    indexes: { by_date: string };
  };
}

export interface SavingsSummary {
  entryCount: number;
  totalAvoidedJunkFeesCents: number;
  totalAvoidedRecurringCents: number;
  totalAvoidedCents: number;
  byAction: Record<SavingsUserAction, number>;
}

let dbPromise: Promise<IDBPDatabase<PriceTruthDb>> | null = null;

function db(): Promise<IDBPDatabase<PriceTruthDb>> {
  if (!dbPromise) {
    dbPromise = openDB<PriceTruthDb>(DB_NAME, DB_VERSION, {
      upgrade(d) {
        if (!d.objectStoreNames.contains(STORE_SESSIONS)) {
          const s = d.createObjectStore(STORE_SESSIONS, { keyPath: "sessionId" });
          s.createIndex("by_updated", "updatedAt");
          s.createIndex("by_origin", "origin");
        }
        if (!d.objectStoreNames.contains(STORE_LEDGER)) {
          const l = d.createObjectStore(STORE_LEDGER, { keyPath: "id" });
          l.createIndex("by_date", "dateIso");
        }
      },
      terminated() {
        dbPromise = null;
      },
    }).catch((e) => {
      dbPromise = null;
      throw e;
    });
  }
  return dbPromise;
}

/** Close the cached connection (tests / cleanup). */
export async function closeLocalDb(): Promise<void> {
  if (!dbPromise) return;
  try {
    (await dbPromise).close();
  } catch {
    /* ignore */
  }
  dbPromise = null;
}

/** Strip query strings / fragments from any URL-like string kept in a persisted session. */
function stripUrlExtras(u: string): string {
  return (u || "").split(/[?#]/)[0]!;
}

/**
 * Persist a checkout session. Origins are reduced to scheme + host and step URLs lose query strings,
 * so no session tokens are ever written to IndexedDB.
 */
export async function saveCheckoutSession(session: CheckoutSession): Promise<void> {
  if (!session || typeof session.sessionId !== "string") return;
  const clean: CheckoutSession = {
    ...session,
    origin: (() => {
      try {
        return new URL(session.origin).origin;
      } catch {
        return stripUrlExtras(session.origin);
      }
    })(),
    steps: (session.steps ?? []).map((s) => ({ ...s, url: stripUrlExtras(s.url) })),
  };
  const d = await db();
  await d.put(STORE_SESSIONS, clean);
}

/** List persisted checkout sessions, most recently updated first. */
export async function listCheckoutSessions(limit = 200): Promise<CheckoutSession[]> {
  const d = await db();
  const all = await d.getAllFromIndex(STORE_SESSIONS, "by_updated");
  return all.reverse().slice(0, limit);
}

export async function getCheckoutSession(sessionId: string): Promise<CheckoutSession | undefined> {
  const d = await db();
  return d.get(STORE_SESSIONS, sessionId);
}

export interface SavingsEntryInput {
  merchantDomain: string;
  avoidedJunkFeesCents: number;
  avoidedRecurringCents: number;
  userAction: SavingsUserAction;
  dateIso?: string;
  id?: string;
}

function newId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return "e-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }
}

const ACTIONS: SavingsUserAction[] = ["abandoned", "unchecked_trap", "proceeded_informed"];

export function isSavingsUserAction(x: unknown): x is SavingsUserAction {
  return typeof x === "string" && (ACTIONS as string[]).includes(x);
}

/** Record a user action in the local savings ledger. Merchant is stored as a bare domain. */
export async function recordSavingsEntry(input: SavingsEntryInput): Promise<SavingsLedgerEntry> {
  if (!isSavingsUserAction(input.userAction)) throw new Error("invalid userAction");
  const entry: SavingsLedgerEntry = {
    id: input.id ?? newId(),
    dateIso: input.dateIso ?? new Date().toISOString(),
    merchantDomain: scrubPiiText(domainOnly(input.merchantDomain), { escapeHtml: false }),
    avoidedJunkFeesCents: Math.max(0, Math.round(input.avoidedJunkFeesCents || 0)),
    avoidedRecurringCents: Math.max(0, Math.round(input.avoidedRecurringCents || 0)),
    userAction: input.userAction,
  };
  const d = await db();
  await d.put(STORE_LEDGER, entry);
  return entry;
}

/** List savings ledger entries, newest first. */
export async function listSavingsEntries(limit = 200): Promise<SavingsLedgerEntry[]> {
  const d = await db();
  const all = await d.getAllFromIndex(STORE_LEDGER, "by_date");
  return all.reverse().slice(0, limit);
}

export async function getSavingsSummary(): Promise<SavingsSummary> {
  const entries = await listSavingsEntries(Number.MAX_SAFE_INTEGER);
  const byAction: Record<SavingsUserAction, number> = { abandoned: 0, unchecked_trap: 0, proceeded_informed: 0 };
  let junk = 0;
  let recurring = 0;
  for (const e of entries) {
    junk += e.avoidedJunkFeesCents;
    recurring += e.avoidedRecurringCents;
    byAction[e.userAction] = (byAction[e.userAction] ?? 0) + 1;
  }
  return {
    entryCount: entries.length,
    totalAvoidedJunkFeesCents: junk,
    totalAvoidedRecurringCents: recurring,
    totalAvoidedCents: junk + recurring,
    byAction,
  };
}

/** Delete all locally stored PriceTruth audit data (sessions + ledger). */
export async function clearLocalData(): Promise<void> {
  const d = await db();
  const tx = d.transaction([STORE_SESSIONS, STORE_LEDGER], "readwrite");
  await Promise.all([tx.objectStore(STORE_SESSIONS).clear(), tx.objectStore(STORE_LEDGER).clear(), tx.done]);
}

/**
 * Amounts a ledger action represents for a session:
 *  - abandoned: junk fees avoided + recurring add-on charges avoided
 *  - unchecked_trap: recurring / pre-checked add-on charges avoided
 *  - proceeded_informed: nothing avoided (informed purchase), recorded for history only
 */
export function savingsForAction(session: CheckoutSession | null, action: SavingsUserAction): { avoidedJunkFeesCents: number; avoidedRecurringCents: number } {
  if (!session || action === "proceeded_informed") return { avoidedJunkFeesCents: 0, avoidedRecurringCents: 0 };
  const recurring = session.findings
    .filter((f) => f.kind === "prechecked_addon" || f.kind === "recurring_payload_mismatch")
    .reduce((a, f) => a + (typeof f.amountCents === "number" ? Math.max(0, f.amountCents) : 0), 0);
  const addonLines = session.lineItems.filter((l) => l.category === "addon").reduce((a, l) => a + Math.max(0, l.amountCents), 0);
  const avoidedRecurringCents = Math.max(recurring, addonLines);
  return {
    avoidedJunkFeesCents: action === "abandoned" ? Math.max(0, session.junkFeesCents) : 0,
    avoidedRecurringCents,
  };
}
