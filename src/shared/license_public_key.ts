/**
 * PriceTruth Pro: embedded Ed25519 PUBLIC verification key (raw 32 bytes, base64).
 *
 * Only the public key lives in the repository. The matching private signing key is kept
 * strictly outside the repo (never committed) and is used only by scripts/generate_license_key.mjs
 * to pre-generate offline license keys. Anyone can verify keys; nobody can forge them without
 * the private key.
 */
export const LICENSE_PUBLIC_KEY_B64 = "NpoPd8hEPOBNBNLvFJWBzdiYI3b5wd8056S8NTZkDIA=";

/** Decode the embedded public key into raw bytes. */
export function licensePublicKeyBytes(): Uint8Array {
  const bin = atob(LICENSE_PUBLIC_KEY_B64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
