/**
 * PriceTruth local fixture server. Binds STRICTLY to 127.0.0.1.
 * Serves the 25 deterministic checkout fixtures, the payment-boundary page, simulated payment
 * iframes, a local /api/checkout echo endpoint, and /fixtures.json (ground-truth manifest).
 *
 * Run: npm run fixtures   (PORT env optional, default 8787)
 */
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FIXTURES, STAGES, SERVER_DEADLINES, fixtureById, type Stage } from "./catalog.ts";
import { manifestJson, renderBoundaryPage, renderFixturePage, renderIndex, renderPaymentIframe, staticFiles } from "./render.ts";

export const FIXTURE_HOST = "127.0.0.1";
export const DEFAULT_PORT = 8787;
const HERE = dirname(fileURLToPath(import.meta.url));

const checkoutLog: { fixture: string | null; contentType: string; body: string; at: number }[] = [];

function send(res: ServerResponse, status: number, body: string, type = "text/html; charset=utf-8"): void {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (c: Buffer) => {
      if (data.length < 65536) data += c.toString("utf8");
    });
    req.on("end", () => resolve(data));
    req.on("error", () => resolve(data));
  });
}

export function handle(req: IncomingMessage, res: ServerResponse): void {
  const base = "http://" + (req.headers.host ?? FIXTURE_HOST + ":" + DEFAULT_PORT);
  const url = new URL(req.url ?? "/", base);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/" || path === "/index.html") return send(res, 200, renderIndex());
  if (path === "/fixtures.json" || path === "/fixtures") {
    return send(res, 200, JSON.stringify(manifestJson("http://" + FIXTURE_HOST + ":" + (url.port || DEFAULT_PORT)), null, 2), "application/json; charset=utf-8");
  }
  if (path === "/healthz") return send(res, 200, "ok", "text/plain");
  if (path === "/payment-boundary") return send(res, 200, renderBoundaryPage());

  const iframe = /^\/payment-iframe\/([a-z]+)$/.exec(path);
  if (iframe) {
    const html = renderPaymentIframe(iframe[1]!);
    return html ? send(res, 200, html) : send(res, 404, "not found", "text/plain");
  }

  const deadline = /^\/api\/deadline\/([a-z0-9-]+)$/.exec(path);
  if (deadline) {
    const iso = SERVER_DEADLINES[deadline[1]!];
    return iso
      ? send(res, 200, JSON.stringify({ fixture: deadline[1], deadlineIso: iso }), "application/json; charset=utf-8")
      : send(res, 404, "{}", "application/json");
  }

  if (path === "/api/checkout") {
    if (req.method === "GET" && url.searchParams.get("log") === "1") {
      return send(res, 200, JSON.stringify(checkoutLog), "application/json; charset=utf-8");
    }
    void readBody(req).then((body) => {
      checkoutLog.push({ fixture: url.searchParams.get("fixture"), contentType: String(req.headers["content-type"] ?? ""), body, at: Date.now() });
      if (checkoutLog.length > 200) checkoutLog.shift();
      if ((req.headers["content-type"] ?? "").includes("application/x-www-form-urlencoded")) {
        return send(res, 200, "<!doctype html><html><body><h1>Order received (fixture)</h1><p>Synthetic confirmation ORD-992841.</p></body></html>");
      }
      send(res, 200, JSON.stringify({ ok: true, orderId: "ORD-992841" }), "application/json; charset=utf-8");
    });
    return;
  }

  const fx = /^\/fixtures\/([a-z0-9-]+)(?:\/([a-z]+))?$/.exec(path);
  if (fx) {
    const f = fixtureById(fx[1]!);
    const stage = (fx[2] ?? "product") as Stage;
    if (f && STAGES.includes(stage)) return send(res, 200, renderFixturePage(f, stage));
    return send(res, 404, "fixture not found", "text/plain");
  }

  if (path === "/favicon.ico") return send(res, 204, "", "image/x-icon");
  send(res, 404, "not found", "text/plain");
}

export function startFixtureServer(port = DEFAULT_PORT): Promise<{ server: Server; port: number; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = createServer(handle);
    server.on("error", reject);
    server.listen(port, FIXTURE_HOST, () => {
      const addr = server.address();
      const actual = typeof addr === "object" && addr ? addr.port : port;
      resolve({ server, port: actual, baseUrl: "http://" + FIXTURE_HOST + ":" + actual });
    });
  });
}

/** Write static HTML snapshots + manifest into fixtures/sites/. */
export function writeStaticSites(): number {
  const files = staticFiles();
  for (const f of files) {
    const p = join(HERE, "sites", f.path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, f.contents);
  }
  writeFileSync(join(HERE, "sites", "fixtures.json"), JSON.stringify(manifestJson("http://" + FIXTURE_HOST + ":" + DEFAULT_PORT), null, 2) + "\n");
  return files.length;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const port = Number(process.env.PORT ?? DEFAULT_PORT);
  if (process.argv.includes("--write-static")) {
    console.log("wrote " + writeStaticSites() + " static fixture files to fixtures/sites/");
  }
  startFixtureServer(port).then(({ baseUrl }) => {
    console.log("PriceTruth fixture server (" + FIXTURES.length + " fixtures) listening on " + baseUrl);
  });
}
