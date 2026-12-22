#!/usr/bin/env node
// PriceTruth Pro offline license key generator (Ed25519).
//
//   node scripts/generate_license_key.mjs [--key /path/ed25519_private.pem] [--count 500] [--out file.txt]
//   node scripts/generate_license_key.mjs --verify file.txt      (verify every key in a batch)
//
// The private signing key lives OUTSIDE the repository (default /workspace/pricetruth-keys/ed25519_private.pem)
// and must never be committed. Output is one key per line, ready for Gumroad's own license-key list.
// Each generated key is verified with the extension's own verifier (src/shared/license.ts) before writing.
import { createPrivateKey, createPublicKey, sign, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";

const DEFAULT_KEY = "/workspace/pricetruth-keys/ed25519_private.pem";

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const repoRoot = resolve(new URL("..", import.meta.url).pathname);
const { verifyLicenseKey, base64UrlEncode } = await import(resolve(repoRoot, "src/shared/license.ts"));
const { licensePublicKeyBytes } = await import(resolve(repoRoot, "src/shared/license_public_key.ts"));

const verifyFile = arg("--verify", null);
if (verifyFile) {
  const keys = readFileSync(verifyFile, "utf8").split(/\r?\n/).filter((l) => l.trim());
  let ok = 0;
  const ids = new Set();
  for (const k of keys) {
    const r = await verifyLicenseKey(k);
    if (r.valid) {
      ok++;
      ids.add(r.licenseId);
    } else console.error("INVALID: " + k.slice(0, 24) + "... (" + r.reason + ")");
  }
  console.log("verified " + ok + "/" + keys.length + " keys; unique license ids: " + ids.size);
  process.exit(ok === keys.length && ids.size === keys.length ? 0 : 1);
}

const keyPath = resolve(arg("--key", DEFAULT_KEY));
const count = Number(arg("--count", "1"));
const out = arg("--out", null);
if (!Number.isInteger(count) || count < 1 || count > 100000) {
  console.error("--count must be an integer between 1 and 100000");
  process.exit(2);
}
if ((keyPath + sep).startsWith(repoRoot + sep)) {
  console.error("Refusing to read a private signing key from inside the repository: " + keyPath);
  process.exit(2);
}
if (!existsSync(keyPath)) {
  console.error("Private key not found: " + keyPath);
  process.exit(2);
}
const privateKey = createPrivateKey(readFileSync(keyPath));
if (privateKey.asymmetricKeyType !== "ed25519") {
  console.error("Private key is not Ed25519");
  process.exit(2);
}
const derivedPub = createPublicKey(privateKey).export({ format: "jwk" }).x;
const embeddedPub = Buffer.from(licensePublicKeyBytes()).toString("base64url");
if (derivedPub !== embeddedPub) {
  console.error("Private key does not match the public key embedded in src/shared/license_public_key.ts");
  process.exit(2);
}

export function makeLicenseKey(id = randomBytes(6).toString("hex")) {
  const payload = JSON.stringify({ v: 1, tier: "pro", id });
  const seg = base64UrlEncode(new TextEncoder().encode(payload));
  const sig = sign(null, Buffer.from(seg, "ascii"), privateKey);
  return "PTPRO-" + seg + "." + base64UrlEncode(new Uint8Array(sig));
}

const keys = [];
const seen = new Set();
while (keys.length < count) {
  const id = randomBytes(6).toString("hex");
  if (seen.has(id)) continue;
  const k = makeLicenseKey(id);
  const r = await verifyLicenseKey(k);
  if (!r.valid) {
    console.error("self-check failed: " + r.reason);
    process.exit(1);
  }
  seen.add(id);
  keys.push(k);
}
if (out) {
  const outPath = resolve(out);
  if ((outPath + sep).startsWith(repoRoot + sep)) {
    console.error("Refusing to write a license key batch inside the repository: " + outPath);
    process.exit(2);
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, keys.join("\n") + "\n", { mode: 0o600 });
  console.log("wrote " + keys.length + " verified keys to " + outPath);
} else {
  process.stdout.write(keys.join("\n") + "\n");
}
