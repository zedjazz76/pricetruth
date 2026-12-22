// PriceTruth MV3 build (esbuild, MIT). Produces a deterministic unpacked extension in dist/.
// No dev server, no HMR/websocket client, no sourcemaps, no external URLs.
import { build } from "esbuild";
import { cpSync, mkdirSync, rmSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const root = process.cwd();
const dist = join(root, "dist");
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

cpSync(join(root, "manifest.json"), join(dist, "manifest.json"));
cpSync(join(root, "rules"), join(dist, "rules"), { recursive: true });
cpSync(join(root, "src/popup/popup.html"), join(dist, "popup/popup.html"));
cpSync(join(root, "src/popup/popup.css"), join(dist, "popup/popup.css"));

// Verify manifest references exist and scan output for external URLs / dev-server artifacts.
const manifest = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8"));
const refs = [manifest.background.service_worker, ...manifest.content_scripts.flatMap((c) => c.js), manifest.action.default_popup, "popup/popup.js", "popup/popup.css"];
for (const r of refs) statSync(join(dist, r));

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
  const txt = readFileSync(f, "utf8");
  total += Buffer.byteLength(txt);
  const urls = txt.match(/\b(?:https?|wss?):\/\/[^\s"'`()<>]+/g) ?? [];
  for (const u of urls) {
    // schema.org / JSON namespace identifiers are data, not network endpoints; still report them.
    problems.push(relative(dist, f) + ": " + u);
  }
  if (/@vite\/client|webpack-dev-server|livereload|EventSource\(/.test(txt)) problems.push(relative(dist, f) + ": dev-server artifact");
}
console.log("dist/ contents:");
for (const f of files) console.log("  " + relative(dist, f).padEnd(32) + String(statSync(f).size).padStart(8) + " B");
console.log("total: " + total + " B in " + files.length + " files");
if (problems.length) {
  console.log("URL/dev-server strings found in dist (review):");
  for (const p of problems) console.log("  " + p);
} else {
  console.log("no http(s)/ws(s) URLs or dev-server artifacts in dist/");
}
