/**
 * Section 10 adversarial audit regressions for the MAIN-world page bridge and manifest scope.
 * At c92d2e6, page_bridge.ts used /[-s]+/g (stripped the letter "s" from keys, so
 * is_subscription / subscription_interval were dropped) and /^d{10,13}$/ + /^d{4}-d{2}-d{2}T/
 * (never parsed numeric / ISO timer deadlines written through Storage.prototype.setItem).
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { normalizeKey, parseTimerTimestamp } from "../../src/content/page_bridge.ts";

describe("page_bridge: key normalization keeps the letter 's'", () => {
  it("normalizes subscription keys exactly like consent_auditor.ts", () => {
    expect(normalizeKey("is_subscription")).toBe("is_subscription");
    expect(normalizeKey("subscription_interval")).toBe("subscription_interval");
    expect(normalizeKey("is_recurring")).toBe("is_recurring");
    expect(normalizeKey("membership")).toBe("membership");
    expect(normalizeKey("fees")).toBe("fees");
    expect(normalizeKey("Is-Subscription")).toBe("is_subscription");
    expect(normalizeKey("subscription interval")).toBe("subscription_interval");
    expect(normalizeKey("  Billing--Cycle ")).toBe("billing_cycle");
  });
});

describe("page_bridge: timer timestamp parsing", () => {
  it("parses epoch milliseconds and seconds", () => {
    const ms = Date.now() + 600_000;
    expect(parseTimerTimestamp(String(ms))).toBe(ms);
    const sec = Math.floor(ms / 1000);
    expect(parseTimerTimestamp(String(sec))).toBe(sec * 1000);
  });

  it("parses ISO-8601 deadlines", () => {
    expect(parseTimerTimestamp("2027-01-15T18:00:00.000Z")).toBe(Date.parse("2027-01-15T18:00:00.000Z"));
    expect(parseTimerTimestamp("2027-01-15T18:00:00-06:00")).toBe(Date.parse("2027-01-15T18:00:00-06:00"));
  });

  it("rejects literal 'd' strings and non-timestamps", () => {
    expect(parseTimerTimestamp("dddddddddd")).toBeNull();
    expect(parseTimerTimestamp("dddd-dd-ddT00:00:00Z")).toBeNull();
    expect(parseTimerTimestamp("not a date")).toBeNull();
    expect(parseTimerTimestamp("")).toBeNull();
  });
});

/** Guard against accidentally unescaped regex character classes / shorthands anywhere in src, rules, fixtures. */
describe("regex hygiene: no unescaped \\s / \\d / \\w / \\b shorthand typos", () => {
  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : /\.(ts|json|mjs|js)$/.test(n) ? [p] : [];
    });
  }

  it("finds no suspicious bare s/d/w/b inside character classes or quantifiers", () => {
    const suspects: string[] = [];
    for (const file of ["src", "rules", "fixtures"].flatMap(walk)) {
      const src = readFileSync(file, "utf8");
      const regexes: { text: string; line: number }[] = [];
      if (file.endsWith(".json")) {
        for (const m of src.matchAll(/"re":\s*"((?:[^"\\]|\\.)*)"/g)) {
          regexes.push({ text: m[1]!, line: src.slice(0, m.index).split("\n").length });
        }
      } else {
        const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
        const visit = (n: ts.Node): void => {
          if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) {
            regexes.push({ text: n.getText(sf), line: sf.getLineAndCharacterOfPosition(n.pos).line + 1 });
          }
          if (ts.isNewExpression(n) && n.expression.getText(sf) === "RegExp" && n.arguments?.[0] && ts.isStringLiteralLike(n.arguments[0])) {
            regexes.push({ text: n.arguments[0].text, line: sf.getLineAndCharacterOfPosition(n.pos).line + 1 });
          }
          ts.forEachChild(n, visit);
        };
        visit(sf);
      }
      for (const r of regexes) {
        // "[-s]" (hyphen + bare s), "[sd]"-style lone shorthand letters next to '-', or "d{10}" / "s+" without backslash.
        const bad =
          /\[[^\]]*-[sdwb](?![a-z])/.test(r.text.replace(/\[(?:\\.|[^\]])*\]/g, (cls) => cls.replace(/\\[sdwbSDWB]/g, ""))) ||
          /(^|[^\\a-zA-Z\[])[sdwb]\{\d/.test(r.text) ||
          /(^|[^\\a-zA-Z])[dwb]\+(?![a-z])/.test(r.text);
        if (bad) suspects.push(file + ":" + r.line + " " + r.text);
      }
    }
    expect(suspects).toEqual([]);
  });
});

describe("manifest: Stage 7 PoC scope", () => {
  it("scopes every content script (including MAIN-world page_bridge.js) to 127.0.0.1 / localhost", () => {
    const manifest = JSON.parse(readFileSync("manifest.json", "utf8")) as {
      host_permissions: string[];
      content_scripts: { js: string[]; matches: string[]; world?: string }[];
      content_security_policy: { extension_pages: string };
    };
    const allowed = ["http://127.0.0.1/*", "http://localhost/*"];
    expect(manifest.host_permissions).toEqual(allowed);
    const bridge = manifest.content_scripts.find((c) => c.js.includes("content/page_bridge.js"));
    expect(bridge).toBeDefined();
    expect(bridge!.world).toBe("MAIN");
    for (const cs of manifest.content_scripts) expect(cs.matches).toEqual(allowed);
    expect(manifest.content_security_policy.extension_pages).toContain("connect-src 'none'");
  });
});
