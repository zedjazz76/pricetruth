// PriceTruth MV3 build (esbuild, MIT). Produces a deterministic unpacked extension in dist/.
// No dev server, no HMR/websocket client, no sourcemaps, no external URLs.
//
//   node scripts/build.mjs          -> dist/       local test build (manifest.json scoped to 127.0.0.1 / localhost)
//   node scripts/build.mjs --prod   -> dist-prod/  dogfood build (manifest.prod.json: https://*/* + http://*/* content scripts)
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const prod = process.argv.includes("--prod");
const root = process.cwd();
const distName = prod ? "dist-prod" : "dist";
const dist = join(root, distName);
const manifestSrc = prod ? "manifest.prod.json" : "manifest.json";
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });

const common = {
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["chrome111", "firefox115"],
  minify: false,
  sourcemap: false,
  legalComments: "none",
  charset: "utf8",
  loader: { ".json": "json" },
  logLevel: "warning",
};

await build({ ...common, entryPoints: [join(root, "src/background/service_worker.ts")], outfile: join(dist, "background/service_worker.js") });
await build({ ...common, entryPoints: [join(root, "src/content/page_bridge.ts")], outfile: join(dist, "content/page_bridge.js") });
await build({ ...common, entryPoints: [join(root, "src/content/index.ts")], outfile: join(dist, "content/index.js") });
await build({ ...common, entryPoints: [join(root, "src/popup/popup.ts")], outfile: join(dist, "popup/popup.js") });

cpSync(join(root, manifestSrc), join(dist, "manifest.json"));
cpSync(join(root, "rules"), join(dist, "rules"), { recursive: true });
cpSync(join(root, "icons"), join(dist, "icons"), { recursive: true });
cpSync(join(root, "src/popup/popup.html"), join(dist, "popup/popup.html"));
cpSync(join(root, "src/popup/popup.css"), join(dist, "popup/popup.css"));

// Verify manifest references exist and scan output for external URLs / dev-server artifacts.
const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
const refs = [
  manifest.background.service_worker,
  ...manifest.content_scripts.flatMap((c) => c.js),
  manifest.action.default_popup,
  "popup/popup.js",
  "popup/popup.css",
  ...Object.values(manifest.icons ?? {}),
  ...Object.values(manifest.action.default_icon ?? {}),
];
for (const r of refs) statSync(join(dist, r));

// Guardrails that must hold for every build (local and production).
const guardrailErrors = [];
if (manifest.permissions.join(",") !== "storage,activeTab") guardrailErrors.push("permissions must be exactly [storage, activeTab]");
if (!String(manifest.content_security_policy?.extension_pages ?? "").includes("connect-src 'none'")) guardrailErrors.push("CSP must include connect-src 'none'");
if (prod) {
  const want = ["https://*/*", "http://*/*"];
  for (const cs of manifest.content_scripts) {
    if (JSON.stringify(cs.matches) !== JSON.stringify(want)) guardrailErrors.push("prod content script " + cs.js.join(",") + " matches must be " + JSON.stringify(want));
  }
} else {
  const want = ["http://127.0.0.1/*", "http://localhost/*"];
  for (const cs of manifest.content_scripts) {
    if (JSON.stringify(cs.matches) !== JSON.stringify(want)) guardrailErrors.push("local content script " + cs.js.join(",") + " matches must stay localhost-scoped");
  }
}

function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const files = walk(dist).sort();
let total = 0;
const problems = [];
for (const f of files) {
  total += statSync(f).size;
  if (/\.png$/i.test(f)) {
    const sig = readFileSync(f).subarray(0, 8).toString("hex");
    if (sig !== "89504e470d0a1a0a") problems.push(relative(dist, f) + ": not a valid PNG");
    continue;
  }
  const txt = readFileSync(f, "utf8");
  const urls = txt.match(/\b(?:https?|wss?):\/\/[^\s"'`()<>]+/g) ?? [];
  for (const u of urls) {
    // schema.org / JSON namespace identifiers are data, not network endpoints; still report them.
    // Manifest match patterns (https://*/*, http://*/*) are scope declarations, not endpoints.
    if (f.endsWith("manifest.json") && /^(?:https?|\*):\/\/\*\/\*$/.test(u)) continue;
    problems.push(relative(dist, f) + ": " + u);
  }
  if (/@vite\/client|webpack-dev-server|livereload|EventSource\(/.test(txt)) problems.push(relative(dist, f) + ": dev-server artifact");
}
console.log(distName + "/ contents (" + (prod ? "production dogfood" : "local test") + " build, manifest from " + manifestSrc + "):");
for (const f of files) console.log("  " + relative(dist, f).padEnd(32) + String(statSync(f).size).padStart(8) + " B");
console.log("total: " + total + " B in " + files.length + " files");
if (problems.length) {
  console.log("URL/dev-server strings found in " + distName + " (review):");
  for (const p of problems) console.log("  " + p);
} else {
  console.log("no http(s)/ws(s) URLs or dev-server artifacts in " + distName + "/");
}
if (guardrailErrors.length) {
  console.error("GUARDRAIL FAILURE:");
  for (const g of guardrailErrors) console.error("  " + g);
  process.exit(1);
}
console.log("guardrails OK: permissions [storage, activeTab]; CSP " + manifest.content_security_policy.extension_pages);
