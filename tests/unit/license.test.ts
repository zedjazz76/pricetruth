/**
 * Pro licensing unit tests: offline Ed25519 verification, tamper resistance, storage re-verification,
 * Free vs Pro gating, and the pre-generated Gumroad key batch.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  activateLicenseKey,
  base64UrlEncode,
  canExportLedger,
  claimEvidenceExport,
  deactivateLicense,
  decideEvidenceExport,
  isProActive,
  loadStoredLicense,
  normalizeLicenseKey,
  shareCardWatermarkFor,
  verifyLicenseKey,
  PRO_CHECKOUT_URL,
  PRO_LICENSE_STORAGE_KEY,
  FREE_EXPORTS_STORAGE_KEY,
} from "../../src/shared/license";
import { licensePublicKeyBytes, LICENSE_PUBLIC_KEY_B64 } from "../../src/shared/license_public_key";
import { renderShareCardSvg, shareCardDataFromSession, SHARE_CARD_FREE_WATERMARK } from "../../src/popup/share_card";

const PROD_PRIVATE = "/workspace/pricetruth-keys/ed25519_private.pem";
const BATCH = "/workspace/pricetruth-keys/gumroad_keys_batch1.txt";
const haveProdKey = existsSync(PROD_PRIVATE);

function rawPub(k: KeyObject): Uint8Array {
  return new Uint8Array(Buffer.from(k.export({ format: "jwk" }).x!, "base64url"));
}

function signKey(priv: KeyObject, payload: unknown, prefix = "PTPRO-"): string {
  const seg = base64UrlEncode(new TextEncoder().encode(typeof payload === "string" ? payload : JSON.stringify(payload)));
  const sig = sign(null, Buffer.from(seg, "ascii"), priv);
  return prefix + seg + "." + base64UrlEncode(new Uint8Array(sig));
}

// Ephemeral keypair so the core verification logic is testable without the production signing key.
const ephemeral = generateKeyPairSync("ed25519");
const ephPub = rawPub(ephemeral.publicKey);
const ephKey = signKey(ephemeral.privateKey, { v: 1, tier: "pro", id: "abc123def456" });

function flipChar(s: string, i: number): string {
  const c = s[i]!;
  const repl = c === "A" ? "B" : "A";
  return s.slice(0, i) + repl + s.slice(i + 1);
}

describe("verifyLicenseKey (offline Ed25519)", () => {
  it("accepts a valid Pro key signed by the matching private key", async () => {
    const r = await verifyLicenseKey(ephKey, ephPub);
    expect(r).toEqual({ valid: true, tier: "pro", licenseId: "abc123def456" });
  });

  it.runIf(haveProdKey)("accepts keys signed by the production private key with the EMBEDDED public key", async () => {
    const priv = createPrivateKey(readFileSync(PROD_PRIVATE));
    expect(Buffer.from(rawPub(createPublicKey(priv))).toString("base64")).toBe(LICENSE_PUBLIC_KEY_B64);
    const k = signKey(priv, { v: 1, tier: "pro", id: "0123456789ab" });
    expect(await verifyLicenseKey(k)).toEqual({ valid: true, tier: "pro", licenseId: "0123456789ab" });
  });

  it("rejects a tampered payload", async () => {
    const dot = ephKey.indexOf(".");
    const tampered = flipChar(ephKey, dot - 2);
    const r = await verifyLicenseKey(tampered, ephPub);
    expect(r.valid).toBe(false);
    expect(r.tier).toBe("free");
  });

  it("rejects a tampered signature", async () => {
    const r = await verifyLicenseKey(flipChar(ephKey, ephKey.length - 3), ephPub);
    expect(r.valid).toBe(false);
    expect(r.tier).toBe("free");
  });

  it("rejects a key signed by a different (forged) private key", async () => {
    const forged = generateKeyPairSync("ed25519");
    const k = signKey(forged.privateKey, { v: 1, tier: "pro", id: "abc123def456" });
    const r = await verifyLicenseKey(k, ephPub);
    expect(r.valid).toBe(false);
    expect(r.reason).toBe("bad_signature");
    // And a test-signed key must not validate against the embedded production public key.
    expect((await verifyLicenseKey(ephKey)).valid).toBe(false);
  });

  it("rejects swapped payload/signature parts and truncated signatures", async () => {
    const [a, b] = ephKey.slice(6).split(".") as [string, string];
    expect((await verifyLicenseKey("PTPRO-" + b + "." + a, ephPub)).valid).toBe(false);
    expect((await verifyLicenseKey("PTPRO-" + a + "." + b.slice(0, 40), ephPub)).reason).toBe("bad_signature_length");
  });

  it("rejects wrong or missing prefix", async () => {
    expect((await verifyLicenseKey(ephKey.replace("PTPRO-", "XXXXX-"), ephPub)).reason).toBe("bad_prefix");
    expect((await verifyLicenseKey(ephKey.slice(6), ephPub)).reason).toBe("bad_prefix");
    expect((await verifyLicenseKey("PTPRO-", ephPub)).valid).toBe(false);
  });

  it("normalizes surrounding/inner whitespace, line breaks, zero-width chars and prefix case", async () => {
    const dot = ephKey.indexOf(".");
    const messy = "  \n\tptpro-" + ephKey.slice(6, dot) + "\n  ." + ephKey.slice(dot + 1, dot + 20) + " \u200B" + ephKey.slice(dot + 20) + "\r\n ";
    const r = await verifyLicenseKey(messy, ephPub);
    expect(r.valid).toBe(true);
    expect(normalizeLicenseKey(" PtPrO-abc.def ")).toBe("PTPRO-abc.def");
  });

  it("fails closed on non-strings, empty, oversized and malformed input", async () => {
    for (const bad of [undefined, null, 42, {}, "", "   ", "PTPRO-..", "PTPRO-@@@.###", "PTPRO-" + "A".repeat(5000)]) {
      const r = await verifyLicenseKey(bad, ephPub);
      expect(r.valid).toBe(false);
      expect(r.tier).toBe("free");
    }
  });

  it("rejects validly signed payloads with wrong version, wrong tier or bad id", async () => {
    expect((await verifyLicenseKey(signKey(ephemeral.privateKey, { v: 2, tier: "pro", id: "abc123" }), ephPub)).reason).toBe("unsupported_version");
    expect((await verifyLicenseKey(signKey(ephemeral.privateKey, { v: 1, tier: "free", id: "abc123" }), ephPub)).reason).toBe("wrong_tier");
    expect((await verifyLicenseKey(signKey(ephemeral.privateKey, { v: 1, tier: "pro", id: "" }), ephPub)).reason).toBe("bad_license_id");
    expect((await verifyLicenseKey(signKey(ephemeral.privateKey, "not json"), ephPub)).reason).toBe("bad_payload");
  });

  it("embeds only a 32-byte public key", () => {
    expect(licensePublicKeyBytes().length).toBe(32);
  });

  it("checkout URL is a plain https link constant", () => {
    expect(PRO_CHECKOUT_URL).toMatch(/^https:\/\//);
  });
});

describe.runIf(existsSync(BATCH))("pre-generated Gumroad batch", () => {
  it("every key in the 500-key batch verifies against the embedded public key with unique ids", async () => {
    const keys = readFileSync(BATCH, "utf8").split(/\r?\n/).filter((l) => l.trim());
    expect(keys.length).toBe(500);
    const ids = new Set<string>();
    for (const k of keys) {
      expect(k.startsWith("PTPRO-")).toBe(true);
      const r = await verifyLicenseKey(k);
      expect(r.valid).toBe(true);
      ids.add(r.licenseId!);
    }
    expect(ids.size).toBe(500);
  });
});

// ---- chrome.storage.local mock -------------------------------------------------------------
function installStorageMock(): Record<string, unknown> {
  const store: Record<string, unknown> = {};
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        async get(keys: string | string[]) {
          const out: Record<string, unknown> = {};
          for (const k of Array.isArray(keys) ? keys : [keys]) if (k in store) out[k] = structuredClone(store[k]);
          return out;
        },
        async set(items: Record<string, unknown>) {
          Object.assign(store, structuredClone(items));
        },
        async remove(keys: string | string[]) {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
        },
      },
    },
  };
  return store;
}

describe.runIf(haveProdKey)("local license persistence (re-verified on load)", () => {
  let store: Record<string, unknown>;
  let prodKey: string;
  beforeEach(() => {
    store = installStorageMock();
    prodKey = signKey(createPrivateKey(readFileSync(PROD_PRIVATE)), { v: 1, tier: "pro", id: "feedface0001" });
  });

  it("activates a valid key, persists it under pt_pro_license and reloads as Pro", async () => {
    expect(await isProActive()).toBe(false);
    const r = await activateLicenseKey("  " + prodKey + "\n");
    expect(r.valid).toBe(true);
    expect(store[PRO_LICENSE_STORAGE_KEY]).toBeTruthy();
    expect((await loadStoredLicense()).licenseId).toBe("feedface0001");
    expect(await isProActive()).toBe(true);
  });

  it("does not persist an invalid key", async () => {
    const r = await activateLicenseKey(flipChar(prodKey, prodKey.length - 2));
    expect(r.valid).toBe(false);
    expect(store[PRO_LICENSE_STORAGE_KEY]).toBeUndefined();
  });

  it("fails closed when local storage is tampered with", async () => {
    await activateLicenseKey(prodKey);
    const rec = store[PRO_LICENSE_STORAGE_KEY] as { key: string };
    store[PRO_LICENSE_STORAGE_KEY] = { ...rec, key: flipChar(rec.key, rec.key.length - 4) };
    expect(await isProActive()).toBe(false);
    expect(store[PRO_LICENSE_STORAGE_KEY]).toBeUndefined();
    store[PRO_LICENSE_STORAGE_KEY] = { tier: "pro", valid: true };
    expect(await isProActive()).toBe(false);
    store[PRO_LICENSE_STORAGE_KEY] = true;
    expect(await isProActive()).toBe(false);
  });

  it("deactivates", async () => {
    await activateLicenseKey(prodKey);
    await deactivateLicense();
    expect(await isProActive()).toBe(false);
  });

  it("Free tier gets exactly 1 evidence bundle (HTML + JSON of the same bundle count once)", async () => {
    expect((await claimEvidenceExport(false, "s1:hashA")).allowed).toBe(true);
    expect((await claimEvidenceExport(false, "s1:hashA")).allowed).toBe(true);
    expect(store[FREE_EXPORTS_STORAGE_KEY]).toEqual({ bundles: ["s1:hashA"] });
    const second = await claimEvidenceExport(false, "s2:hashB");
    expect(second.allowed).toBe(false);
    expect((await claimEvidenceExport(true, "s2:hashB")).allowed).toBe(true);
  });
});

describe("Free vs Pro gating", () => {
  it("evidence export decisions", () => {
    expect(decideEvidenceExport(false, { bundles: [] }, "a").allowed).toBe(true);
    expect(decideEvidenceExport(false, { bundles: ["a"] }, "a").allowed).toBe(true);
    expect(decideEvidenceExport(false, { bundles: ["a"] }, "b").allowed).toBe(false);
    expect(decideEvidenceExport(true, { bundles: ["a", "b"] }, "c").allowed).toBe(true);
  });
  it("watermark only on Free cards; ledger export only on Pro", () => {
    expect(shareCardWatermarkFor(false)).toBe(true);
    expect(shareCardWatermarkFor(true)).toBe(false);
    expect(canExportLedger(false)).toBe(false);
    expect(canExportLedger(true)).toBe(true);
  });
  it("Share Drip-Fee Card draws the Free watermark only when requested", () => {
    const data = shareCardDataFromSession({
      sessionId: "s",
      origin: "https://shop.example",
      stage: "review",
      steps: [],
      lineItems: [],
      findings: [],
      advertisedPriceCents: 7800,
      currentTotalCents: 11460,
      legitimateTaxCents: 0,
      shippingCents: 0,
      junkFeesCents: 3660,
      dripFeeRatioPct: 46.9,
      updatedAt: 0,
    } as never);
    const free = renderShareCardSvg(data, { watermark: shareCardWatermarkFor(false) });
    const pro = renderShareCardSvg(data, { watermark: shareCardWatermarkFor(true) });
    expect(free).toContain(SHARE_CARD_FREE_WATERMARK);
    expect(pro).not.toContain(SHARE_CARD_FREE_WATERMARK);
    expect(renderShareCardSvg(data)).not.toContain(SHARE_CARD_FREE_WATERMARK);
  });
});
