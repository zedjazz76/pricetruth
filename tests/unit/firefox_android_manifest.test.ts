/**
 * Firefox for Android (AMO) manifest + release version checks (v0.1.1).
 * gecko_android must be present for AMO to offer the add-on on Firefox for Android at all;
 * its strict_min_version must cover every API PriceTruth relies on (see README "Firefox for Android").
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

type Manifest = {
  version: string;
  permissions: string[];
  content_security_policy: { extension_pages: string };
  background: Record<string, unknown>;
  browser_specific_settings?: {
    gecko?: { id?: string; strict_min_version?: string; data_collection_permissions?: { required?: string[] } };
    gecko_android?: { strict_min_version?: string; strict_max_version?: string };
  };
};

const load = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const ff = load("manifest.firefox.json") as Manifest;
const chrome = load("manifest.json") as Manifest;
const prod = load("manifest.prod.json") as Manifest;
const pkg = load("package.json") as { version: string };
const lock = load("package-lock.json") as { version: string; packages: Record<string, { version?: string }> };

const ver = (v: string | undefined) => Number.parseFloat(v ?? "0");

describe("release version 0.1.1", () => {
  it("is 0.1.1 in package.json, package-lock.json and all three manifests", () => {
    expect(pkg.version).toBe("0.1.1");
    expect(lock.version).toBe("0.1.1");
    expect(lock.packages[""]?.version).toBe("0.1.1");
    for (const m of [chrome, prod, ff]) expect(m.version).toBe("0.1.1");
  });
});

describe("Firefox for Android manifest (browser_specific_settings.gecko_android)", () => {
  it("declares gecko_android so AMO lists the add-on for Firefox for Android", () => {
    expect(ff.browser_specific_settings?.gecko_android).toBeDefined();
    expect(typeof ff.browser_specific_settings?.gecko_android).toBe("object");
  });

  it("sets gecko_android.strict_min_version to 142.0 (data_collection_permissions on Android needs >= 142)", () => {
    const min = ff.browser_specific_settings?.gecko_android?.strict_min_version;
    expect(min).toBe("142.0");
    // Must also be >= the Ed25519 Web Crypto floor (Firefox 129) and the desktop gecko floor.
    expect(ver(min)).toBeGreaterThanOrEqual(142);
    expect(ver(min)).toBeGreaterThanOrEqual(ver(ff.browser_specific_settings?.gecko?.strict_min_version));
    expect(ver(min)).toBeGreaterThanOrEqual(129);
  });

  it("keeps the desktop gecko settings unchanged", () => {
    const g = ff.browser_specific_settings?.gecko;
    expect(g?.id).toBe("pricetruth@robertdunn.dev");
    expect(g?.strict_min_version).toBe("129.0");
    expect(g?.data_collection_permissions?.required).toEqual(["none"]);
  });

  it("uses an event-page background (background.scripts), since Android has no MV3 service workers", () => {
    expect(Array.isArray(ff.background["scripts"])).toBe(true);
    expect(ff.background["service_worker"]).toBeUndefined();
  });

  it("keeps the zero-egress guardrails in the Firefox manifest", () => {
    expect(ff.permissions).toEqual(["storage", "activeTab"]);
    expect(ff.content_security_policy.extension_pages).toContain("connect-src 'none'");
  });

  it("does not add browser_specific_settings to the Chrome/Edge manifests", () => {
    expect((chrome as unknown as Record<string, unknown>)["browser_specific_settings"]).toBeUndefined();
    expect((prod as unknown as Record<string, unknown>)["browser_specific_settings"]).toBeUndefined();
  });
});

describe("popup is mobile-ready", () => {
  const html = readFileSync("src/popup/popup.html", "utf8");
  const css = readFileSync("src/popup/popup.css", "utf8");
  it("declares a responsive viewport", () => {
    expect(html).toMatch(/<meta name="viewport" content="width=device-width, initial-scale=1"/);
  });
  it("has no fixed desktop body width", () => {
    expect(css).not.toMatch(/\b(body|main)\s*\{[^}]*[^-]width:\s*\d{3,}px/);
  });
  it("enlarges touch targets to at least 44px on coarse pointers / narrow screens", () => {
    const m = /@media[^{]*(pointer:\s*coarse|max-width:\s*\d+px)[^{]*\{([\s\S]*?)\n\}\n/.exec(css);
    expect(m).not.toBeNull();
    expect(m![2]).toMatch(/min-height:\s*44px/);
  });
});
