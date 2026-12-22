/**
 * PriceTruth Pro: 100% offline Ed25519 license-key verification and Free/Pro gating.
 *
 * Key format (human-pasteable, no PII, safe to pre-generate in bulk for a storefront):
 *   PTPRO-<base64url(payload JSON)>.<base64url(64-byte Ed25519 signature)>
 *   payload JSON: {"v":1,"tier":"pro","id":"<12 hex chars>"}
 * The signature covers the ASCII bytes of the base64url payload segment.
 *
 * Verification uses the browser/Node Web Crypto Ed25519 implementation (zero dependencies) and
 * NEVER touches the network: no activation server, no license pings, so connect-src 'none' holds.
 * Every check fails closed: malformed, tampered, forged or wrong-tier keys are treated as Free.
 */
import { licensePublicKeyBytes } from "./license_public_key.ts";

/** One-line update once the Gumroad product URL is finalized. Opened as a normal link in a new tab (no fetch). */
export const PRO_CHECKOUT_URL = "https://pricetruth.gumroad.com/l/pricetruth-pro";
export const PRO_PRICE_LABEL = "$14.99 lifetime";
export const LICENSE_PREFIX = "PTPRO-";
export const LICENSE_VERSION = 1;
export const PRO_LICENSE_STORAGE_KEY = "pt_pro_license";
export const FREE_EXPORTS_STORAGE_KEY = "pt_free_exports_used";
/** Free tier includes this many FTC/chargeback evidence bundles (HTML + JSON of the same bundle count once). */
export const FREE_EVIDENCE_EXPORT_LIMIT = 1;

export type LicenseTier = "free" | "pro";

export interface LicenseVerification {
  valid: boolean;
  tier: LicenseTier;
  licenseId?: string;
  reason?: string;
}

export interface LicensePayload {
  v: number;
  tier: string;
  id: string;
}

const B64URL_RE = /^[A-Za-z0-9_-]+$/;
const LICENSE_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_KEY_LENGTH = 1024;

function fail(reason: string): LicenseVerification {
  return { valid: false, tier: "free", reason };
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlDecode(s: string): Uint8Array | null {
  if (!B64URL_RE.test(s) || s.length % 4 === 1) return null;
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4);
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    // Reject non-canonical encodings.
    if (base64UrlEncode(out) !== s) return null;
    return out;
  } catch {
    return null;
  }
}

/**
 * Normalize a pasted key: drop zero-width characters, strip ALL whitespace (including line breaks
 * inserted by email clients), and accept the prefix in any letter case.
 */
export function normalizeLicenseKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  if (raw.length > MAX_KEY_LENGTH * 4) return null;
  const compact = raw.replace(/[\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, "");
  if (!compact || compact.length > MAX_KEY_LENGTH) return null;
  if (compact.slice(0, LICENSE_PREFIX.length).toUpperCase() !== LICENSE_PREFIX) return null;
  return LICENSE_PREFIX + compact.slice(LICENSE_PREFIX.length);
}

async function ed25519Verify(publicKey: Uint8Array, signature: Uint8Array, message: Uint8Array): Promise<boolean> {
  const key = await crypto.subtle.importKey("raw", publicKey as BufferSource, { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "Ed25519" }, key, signature as BufferSource, message as BufferSource);
}

/**
 * Verify an offline Pro license key. Resolves { valid: true, tier: "pro", licenseId } only when the
 * Ed25519 signature over the payload verifies against the embedded public key and the payload is a
 * v1 Pro payload. Never throws.
 */
export async function verifyLicenseKey(rawKey: unknown, publicKey: Uint8Array = licensePublicKeyBytes()): Promise<LicenseVerification> {
  try {
    if (typeof rawKey !== "string" || !rawKey.trim()) return fail("empty");
    const normalized = normalizeLicenseKey(rawKey);
    if (!normalized) return fail("bad_prefix");
    const body = normalized.slice(LICENSE_PREFIX.length);
    const parts = body.split(".");
    if (parts.length !== 2) return fail("malformed");
    const [payloadSeg, sigSeg] = parts as [string, string];
    const payloadBytes = base64UrlDecode(payloadSeg);
    const sigBytes = base64UrlDecode(sigSeg);
    if (!payloadBytes || !sigBytes) return fail("malformed_encoding");
    if (sigBytes.length !== 64) return fail("bad_signature_length");
    if (publicKey.length !== 32) return fail("bad_public_key");
    let ok = false;
    try {
      ok = await ed25519Verify(publicKey, sigBytes, new TextEncoder().encode(payloadSeg));
    } catch {
      return fail("verification_unavailable");
    }
    if (!ok) return fail("bad_signature");
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payloadBytes));
    } catch {
      return fail("bad_payload");
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return fail("bad_payload");
    const p = payload as Partial<LicensePayload>;
    if (p.v !== LICENSE_VERSION) return fail("unsupported_version");
    if (p.tier !== "pro") return fail("wrong_tier");
    if (typeof p.id !== "string" || !LICENSE_ID_RE.test(p.id)) return fail("bad_license_id");
    return { valid: true, tier: "pro", licenseId: p.id };
  } catch {
    return fail("error");
  }
}

// ---------------------------------------------------------------------------------------------
// Local persistence (chrome.storage.local). The stored key is re-verified on every load.
// ---------------------------------------------------------------------------------------------

type StorageArea = { get(keys: string | string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void>; remove(keys: string | string[]): Promise<void> };

function localStorageArea(): StorageArea | null {
  const c = (globalThis as { chrome?: { storage?: { local?: StorageArea } } }).chrome;
  return c?.storage?.local ?? null;
}

export interface StoredProLicense {
  key: string;
  licenseId: string;
  activatedAtIso: string;
}

/** Re-verify the stored license. Tampered storage (edited key, forged object) fails closed to Free and is purged. */
export async function loadStoredLicense(): Promise<LicenseVerification> {
  const area = localStorageArea();
  if (!area) return fail("storage_unavailable");
  try {
    const got = await area.get(PRO_LICENSE_STORAGE_KEY);
    const stored = got[PRO_LICENSE_STORAGE_KEY];
    if (stored === undefined || stored === null) return fail("not_activated");
    const key = typeof stored === "string" ? stored : typeof stored === "object" ? (stored as { key?: unknown }).key : undefined;
    const res = await verifyLicenseKey(key);
    if (!res.valid) {
      await area.remove(PRO_LICENSE_STORAGE_KEY).catch(() => undefined);
      return { ...res, reason: "stored_" + (res.reason ?? "invalid") };
    }
    return res;
  } catch {
    return fail("storage_error");
  }
}

export async function isProActive(): Promise<boolean> {
  return (await loadStoredLicense()).valid;
}

/** Verify and, only if valid, persist the key locally. */
export async function activateLicenseKey(rawKey: unknown): Promise<LicenseVerification> {
  const res = await verifyLicenseKey(rawKey);
  if (!res.valid) return res;
  const area = localStorageArea();
  if (!area) return fail("storage_unavailable");
  const normalized = normalizeLicenseKey(rawKey as string)!;
  const record: StoredProLicense = { key: normalized, licenseId: res.licenseId!, activatedAtIso: new Date().toISOString() };
  await area.set({ [PRO_LICENSE_STORAGE_KEY]: record });
  return res;
}

export async function deactivateLicense(): Promise<void> {
  const area = localStorageArea();
  if (area) await area.remove(PRO_LICENSE_STORAGE_KEY);
}

// ---------------------------------------------------------------------------------------------
// Free vs Pro gating (pure decision helpers + local free-export counter).
// ---------------------------------------------------------------------------------------------

export interface FreeExportUsage {
  /** Distinct evidence bundles already exported for free. */
  bundles: string[];
}

export interface EvidenceExportDecision {
  allowed: boolean;
  /** True when this export consumes (part of) the free allowance. */
  usesFreeAllowance: boolean;
  freeRemaining: number;
}

export function normalizeFreeUsage(raw: unknown): FreeExportUsage {
  if (typeof raw === "number" && Number.isFinite(raw)) return { bundles: raw > 0 ? ["legacy"] : [] };
  if (raw && typeof raw === "object" && Array.isArray((raw as { bundles?: unknown }).bundles)) {
    return { bundles: (raw as { bundles: unknown[] }).bundles.filter((b): b is string => typeof b === "string") };
  }
  return { bundles: [] };
}

/**
 * Decide whether an evidence bundle export is allowed.
 * Pro: always. Free: up to FREE_EVIDENCE_EXPORT_LIMIT distinct bundles; re-exporting a bundle that
 * already used the free allowance (e.g. the JSON and then the HTML of the same bundle) stays allowed.
 */
export function decideEvidenceExport(isPro: boolean, usage: FreeExportUsage, bundleId: string): EvidenceExportDecision {
  if (isPro) return { allowed: true, usesFreeAllowance: false, freeRemaining: FREE_EVIDENCE_EXPORT_LIMIT };
  const used = usage.bundles.length;
  const remaining = Math.max(0, FREE_EVIDENCE_EXPORT_LIMIT - used);
  if (usage.bundles.includes(bundleId)) return { allowed: true, usesFreeAllowance: false, freeRemaining: remaining };
  if (remaining > 0) return { allowed: true, usesFreeAllowance: true, freeRemaining: remaining - 1 };
  return { allowed: false, usesFreeAllowance: false, freeRemaining: 0 };
}

export async function readFreeExportUsage(): Promise<FreeExportUsage> {
  const area = localStorageArea();
  if (!area) return { bundles: [] };
  try {
    const got = await area.get(FREE_EXPORTS_STORAGE_KEY);
    return normalizeFreeUsage(got[FREE_EXPORTS_STORAGE_KEY]);
  } catch {
    return { bundles: [] };
  }
}

/** Check (and, if it consumes the free allowance, record) an evidence export for the given bundle id. */
export async function claimEvidenceExport(isPro: boolean, bundleId: string): Promise<EvidenceExportDecision> {
  const usage = await readFreeExportUsage();
  const decision = decideEvidenceExport(isPro, usage, bundleId);
  if (decision.allowed && decision.usesFreeAllowance) {
    const area = localStorageArea();
    if (area) await area.set({ [FREE_EXPORTS_STORAGE_KEY]: { bundles: [...usage.bundles, bundleId] } });
  }
  return decision;
}

/** Share Drip-Fee Cards: Free cards carry a subtle watermark; Pro cards are clean. */
export function shareCardWatermarkFor(isPro: boolean): boolean {
  return !isPro;
}

/** Full Savings Ledger CSV/JSON export is Pro-only. */
export function canExportLedger(isPro: boolean): boolean {
  return isPro;
}
