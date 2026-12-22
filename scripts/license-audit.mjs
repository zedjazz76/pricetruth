// License audit: lists every package in package-lock.json (direct + transitive, incl. optional
// platform binaries) and fails if any license is outside the allowlist.
import { readFileSync } from "node:fs";
const ALLOWED = new Set(["MIT", "Apache-2.0", "ISC", "BSD-2-Clause", "BSD-3-Clause", "0BSD"]);
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const direct = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
const rows = [];
for (const [path, meta] of Object.entries(lock.packages)) {
  if (!path) continue;
  const name = path.replace(/^.*node_modules\//, "");
  rows.push({ name, version: meta.version, license: meta.license ?? "UNKNOWN", direct: direct.has(name) && path === "node_modules/" + name });
}
rows.sort((a, b) => a.name.localeCompare(b.name));
const byLicense = {};
for (const r of rows) (byLicense[r.license] ??= []).push(r.name + "@" + r.version);
console.log("PriceTruth dependency license audit (package-lock.json, " + rows.length + " packages incl. transitive/optional)");
console.log("Direct dependencies:");
for (const r of rows.filter((r) => r.direct)) console.log("  " + r.name + "@" + r.version + "  " + r.license);
console.log("By license:");
for (const [lic, list] of Object.entries(byLicense).sort()) console.log("  " + lic + ": " + list.length + "  [" + [...new Set(list)].join(", ") + "]");
const bad = rows.filter((r) => !ALLOWED.has(r.license));
const copyleft = rows.filter((r) => /GPL/i.test(r.license));
console.log("GPL/AGPL/LGPL packages: " + copyleft.length);
if (bad.length) {
  console.log("FAIL: packages outside MIT/Apache-2.0/ISC/BSD allowlist:");
  for (const r of bad) console.log("  " + r.name + "@" + r.version + "  " + r.license);
  process.exit(1);
}
console.log("PASS: all " + rows.length + " packages are MIT / Apache-2.0 / ISC / BSD.");
