// Builds store submission packages into store-packages/ (gitignored):
//   pricetruth-chrome-v<ver>.zip          Chrome Web Store (manifest.json at zip root)
//   pricetruth-edge-v<ver>.zip            Microsoft Edge Add-ons (manifest.json at zip root)
//   pricetruth-firefox-v<ver>.zip         Firefox AMO (manifest.firefox.json as manifest.json at zip root)
//   pricetruth-firefox-source-v<ver>.zip  AMO reviewer source package (clean sources + BUILD.md)
// Every packaged manifest is re-checked for the zero-egress guardrails before zipping.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { deflateRawSync } from "node:zlib";

const root = process.cwd();
const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
const outDir = join(root, "store-packages");
const stageRoot = join(root, ".stores-stage");
const CSP = "script-src 'self'; object-src 'none'; connect-src 'none';";

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

// Deterministic ZIP writer: flat root, sorted entries, fixed timestamps.
const crcTable = new Int32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
function crc32(buf) {
  let c = -1;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}
function zipDir(dir, zipPath, prefix = "") {
  const files = walk(dir).map((f) => relative(dir, f).split(sep).join("/")).sort();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const rel of files) {
    const name = Buffer.from(prefix + rel, "utf8");
    const data = readFileSync(join(dir, rel));
    const comp = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0, 10);
    lh.writeUInt16LE(0x21, 12); // 1980-01-01
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(offset, 42);
    locals.push(lh, name, comp);
    centrals.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  writeFileSync(zipPath, Buffer.concat([...locals, cd, end]));
  return files;
}

function checkManifest(path, label, { firefox = false } = {}) {
  const m = JSON.parse(readFileSync(path, "utf8"));
  const errs = [];
  if (m.manifest_version !== 3) errs.push("manifest_version must be 3");
  if (JSON.stringify(m.permissions) !== JSON.stringify(["storage", "activeTab"])) errs.push("permissions must be exactly [storage, activeTab]");
  if (m.content_security_policy?.extension_pages !== CSP) errs.push("CSP must be exactly " + CSP);
  if (m.host_permissions && JSON.stringify(m.host_permissions) !== JSON.stringify(["http://127.0.0.1/*", "http://localhost/*"])) errs.push("unexpected host_permissions");
  for (const cs of m.content_scripts) {
    if (JSON.stringify(cs.matches) !== JSON.stringify(["https://*/*", "http://*/*"])) errs.push("content script matches must be https://*/* + http://*/*");
  }
  if (firefox) {
    if (!Array.isArray(m.background?.scripts)) errs.push("firefox background.scripts required");
    const g = m.browser_specific_settings?.gecko;
    if (!g?.id) errs.push("gecko.id required");
    if (JSON.stringify(g?.data_collection_permissions?.required) !== JSON.stringify(["none"])) errs.push("gecko data_collection_permissions required must be [none]");
    const ga = m.browser_specific_settings?.gecko_android;
    if (!ga || typeof ga !== "object") errs.push("gecko_android required so AMO offers the add-on on Firefox for Android");
    else if (!(Number.parseFloat(ga.strict_min_version) >= 142)) errs.push("gecko_android.strict_min_version must be >= 142.0");
  }
  if (errs.length) throw new Error(label + " guardrail failure: " + errs.join("; "));
}

function scanNoSecrets(dir) {
  const bad = [];
  for (const f of walk(dir)) {
    const rel = relative(dir, f);
    if (/private|\.pem$|keys_batch|pricetruth-keys/i.test(rel)) bad.push(rel);
    if (/\.(png)$/i.test(f)) continue;
    const txt = readFileSync(f, "utf8");
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=]{20,}/.test(txt)) bad.push(rel + " (private key material)");
    if (/PTPRO-[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{60,}/.test(txt)) bad.push(rel + " (license key)");
  }
  if (bad.length) throw new Error("secret material in package: " + bad.join(", "));
}

rmSync(stageRoot, { recursive: true, force: true });
rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

execFileSync(process.execPath, [join(root, "scripts/build.mjs"), "--prod"], { stdio: "inherit" });

const chromeStage = join(stageRoot, "chrome");
cpSync(join(root, "dist-prod"), chromeStage, { recursive: true });
const ffStage = join(stageRoot, "firefox");
cpSync(join(root, "dist-prod"), ffStage, { recursive: true });
cpSync(join(root, "manifest.firefox.json"), join(ffStage, "manifest.json"));

checkManifest(join(chromeStage, "manifest.json"), "chrome/edge");
checkManifest(join(ffStage, "manifest.json"), "firefox", { firefox: true });
scanNoSecrets(chromeStage);
scanNoSecrets(ffStage);

const results = [];
for (const [name, stage] of [
  ["pricetruth-chrome-v" + version + ".zip", chromeStage],
  ["pricetruth-edge-v" + version + ".zip", chromeStage],
  ["pricetruth-firefox-v" + version + ".zip", ffStage],
]) {
  const zp = join(outDir, name);
  const files = zipDir(stage, zp);
  results.push([name, files]);
}

// AMO reviewer source package: clean, reproducible sources only.
const srcStage = join(stageRoot, "source");
mkdirSync(srcStage, { recursive: true });
const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n").filter(Boolean);
const exclude = [/^dist/, /^store-packages\//, /^test-results\//, /\.zip$/];
for (const f of [...new Set(tracked)].sort()) {
  if (exclude.some((re) => re.test(f))) continue;
  mkdirSync(join(srcStage, f, ".."), { recursive: true });
  cpSync(join(root, f), join(srcStage, f));
}
writeFileSync(
  join(srcStage, "BUILD.md"),
  [
    "# Building PriceTruth from source (for AMO reviewers)",
    "",
    "Requirements: Node.js >= 22 and npm. No code generation, no minification, no network access at runtime.",
    "",
    "    npm ci",
    "    node scripts/build.mjs --prod                     # Chrome/Edge build -> dist-prod/",
    "    cp manifest.firefox.json dist-prod/manifest.json  # Firefox build: replace the manifest",
    "",
    "Or in one step: npm run package:stores produces store-packages/pricetruth-firefox-v" + version + ".zip.",
    "",
    "The build uses esbuild (pinned in package-lock.json) to bundle TypeScript entry points as readable,",
    "unminified IIFE files (sourcemap: false, minify: false). popup.html/css, rules/, icons/ and the manifest are copied verbatim.",
    "The only runtime dependency is idb (ISC), bundled into the output.",
    "",
    "License keys: src/shared/license_public_key.ts contains ONLY the Ed25519 public verification key.",
    "The private signing key is not part of this source and is never needed to build or review the extension.",
    "",
  ].join("\n"),
);
scanNoSecrets(srcStage);
{
  const name = "pricetruth-firefox-source-v" + version + ".zip";
  const files = zipDir(srcStage, join(outDir, name), "pricetruth-source/");
  results.push([name, files]);
}

rmSync(stageRoot, { recursive: true, force: true });
console.log("store packages:");
for (const [name, files] of results) {
  const zp = join(outDir, name);
  console.log("  " + relative(root, zp) + "  " + statSync(zp).size + " B  (" + files.length + " files)");
}
console.log("guardrails OK in all packages: permissions [storage, activeTab]; CSP " + CSP + "; no private keys or license batches");
