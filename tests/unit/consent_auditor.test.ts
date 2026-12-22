import { describe, it, expect } from "vitest";
import {
  extractAllowlistedPayload,
  detectUiOfferClaim,
  evaluatePayloadVsUi,
  scanPrecheckedAddons,
  scanHiddenRecurringForms,
  isForbiddenPayloadKey,
} from "../../src/content/consent_auditor";
import { applyTrapFindings, badgeFor } from "../../src/shared/funnel_state";

interface StubInit {
  tag: string;
  attrs?: Record<string, string>;
  text?: string;
  checked?: boolean;
  value?: string;
  children?: StubNode[];
}

interface StubNode {
  tagName: string;
  textContent: string;
  checked?: boolean;
  value?: string;
  children: StubNode[];
  parentElement: StubNode | null;
  classList: { contains: (c: string) => boolean };
  getAttribute: (k: string) => string | null;
  hasAttribute: (k: string) => boolean;
  closest: (sel: string) => StubNode | null;
  matches: (sel: string) => boolean;
  querySelector: (sel: string) => StubNode | null;
  querySelectorAll: (sel: string) => StubNode[];
  contains: (other: StubNode) => boolean;
}

function makeEl(init: StubInit, parent: StubNode | null = null): StubNode {
  const attrs = init.attrs ?? {};
  const classes = (attrs["class"] ?? "").split(/\s+/).filter(Boolean);
  const node: StubNode = {
    tagName: init.tag.toUpperCase(),
    textContent: init.text ?? "",
    checked: init.checked ?? "checked" in attrs,
    value: init.value ?? attrs["value"] ?? "",
    children: [],
    parentElement: parent,
    classList: { contains: (c: string) => classes.includes(c) },
    getAttribute: (k: string) => (k in attrs ? attrs[k]! : null),
    hasAttribute: (k: string) => k in attrs,
    matches: (sel: string) => {
      for (const part of sel.split(",").map((s) => s.trim())) {
        if (part === node.tagName.toLowerCase()) return true;
        if (part.startsWith(".") && classes.includes(part.slice(1))) return true;
        const m = /^\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i.exec(part);
        if (m) {
          const k = m[1]!;
          if (m[2] !== undefined ? attrs[k] === m[2] : k in attrs) return true;
        }
        const tm = /^([a-z]+)\[([a-z0-9_-]+)="([^"]*)"\]$/i.exec(part);
        if (tm && node.tagName.toLowerCase() === tm[1]!.toLowerCase() && attrs[tm[2]!] === tm[3]) return true;
      }
      return false;
    },
    closest: (sel: string) => {
      let cur: StubNode | null = node;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    },
    querySelector: (sel: string) => node.querySelectorAll(sel)[0] ?? null,
    querySelectorAll: (sel: string) => {
      const out: StubNode[] = [];
      const walk = (n: StubNode) => {
        for (const c of n.children) {
          if (c.matches(sel)) out.push(c);
          walk(c);
        }
      };
      walk(node);
      return out;
    },
    contains: (other: StubNode) => {
      let cur: StubNode | null = other;
      while (cur) {
        if (cur === node) return true;
        cur = cur.parentElement;
      }
      return false;
    },
  };
  for (const ch of init.children ?? []) {
    ch.parentElement = node;
    node.children.push(ch);
  }
  if (!init.text && node.children.length) {
    node.textContent = node.children.map((c) => c.textContent).join(" ");
  }
  return node;
}


describe("consent_auditor: allowlisted payload extraction & payment-key exclusion", () => {
  it("extracts allowlisted recurring keys from JSON and nested objects", () => {
    const res = extractAllowlistedPayload(
      JSON.stringify({
        fixture: "trap-recurring-fetch-json",
        checkout: {
          plan: "pro",
          recurring: true,
          auto_renew: true,
          billing_interval: "monthly",
        },
        cardNumber: "4111-1111-1111-1111",
        cvv: "123",
        email: "alex@example.invalid",
        password: "secret",
      }),
    );
    expect(res.indicatesRecurring).toBe(true);
    expect(res.matchedKeys).toEqual({
      recurring: true,
      auto_renew: true,
      billing_interval: "monthly",
    });
    expect(Object.keys(res.matchedKeys)).not.toContain("cardnumber");
    expect(Object.keys(res.matchedKeys)).not.toContain("cvv");
    expect(Object.keys(res.matchedKeys)).not.toContain("email");
    expect(Object.keys(res.matchedKeys)).not.toContain("password");
  });

  it("extracts allowlisted keys from URLSearchParams / urlencoded strings", () => {
    const res = extractAllowlistedPayload("plan=lifetime&recurring=true&auto_renew=1&billing_interval=monthly&card_cvc=999");
    expect(res.indicatesRecurring).toBe(true);
    expect(res.matchedKeys["recurring"]).toBe("true");
    expect(res.matchedKeys["billing_interval"]).toBe("monthly");
    expect(res.matchedKeys["card_cvc"]).toBeUndefined();
  });

  it("does NOT flag explicit one-time / non-recurring payloads", () => {
    const res = extractAllowlistedPayload(
      JSON.stringify({ recurring: false, auto_renew: false, billing_interval: "one_time", plan_type: "single" }),
    );
    expect(res.indicatesRecurring).toBe(false);
    expect(res.reasons).toHaveLength(0);
  });

  it("blocks all sensitive payment and PII key names", () => {
    for (const k of ["cardNumber", "cc_num", "cvv", "cvc", "csc", "pan", "password", "ssn", "iban", "routing_number", "exp_date", "customer_email", "shipping_address", "phone"]) {
      expect(isForbiddenPayloadKey(k)).toBe(true);
    }
    expect(isForbiddenPayloadKey("billing_interval")).toBe(false);
    expect(isForbiddenPayloadKey("auto_renew")).toBe(false);
  });
});

describe("consent_auditor: UI-vs-payload mismatch evaluation", () => {
  it("flags recurring payload when UI claims one-time purchase", () => {
    const payload = extractAllowlistedPayload(JSON.stringify({ recurring: true, auto_renew: true, billing_interval: "monthly" }));
    const ui = detectUiOfferClaim("One-time purchase — $29.00");
    expect(ui.claimsOneTime).toBe(true);
    expect(ui.disclosesRecurring).toBe(false);

    const finding = evaluatePayloadVsUi(payload, ui, "review", "fetch", 1000);
    expect(finding).not.toBeNull();
    expect(finding!.kind).toBe("recurring_payload_mismatch");
    expect(finding!.summary).toContain("FETCH");
    expect(finding!.summary).toContain("recurring=true");
  });

  it("does NOT flag when UI explicitly discloses recurring monthly billing", () => {
    const payload = extractAllowlistedPayload(JSON.stringify({ recurring: true, billing_interval: "monthly" }));
    const ui = detectUiOfferClaim("Pro Plan — $29.00 billed monthly, renews automatically");
    expect(ui.disclosesRecurring).toBe(true);
    expect(evaluatePayloadVsUi(payload, ui, "review", "fetch", 1000)).toBeNull();
  });
});

describe("consent_auditor: DOM pre-checked add-ons & hidden recurring forms", () => {
  it("detects pre-checked warranty and VIP membership checkboxes while ignoring unchecked, legal, and payment checkboxes", () => {
    const root = makeEl({
      tag: "div",
      children: [
        makeEl({
          tag: "fieldset",
          attrs: { class: "addons" },
          children: [
            makeEl({ tag: "legend", text: "Optional add-ons" }),
            makeEl({
              tag: "label",
              text: "2-Year Protection Plan (Warranty) (+$12.99)",
              children: [
                makeEl({
                  tag: "input",
                  attrs: { type: "checkbox", name: "addon_warranty", id: "addon-warranty", "data-addon-cents": "1299", checked: "" },
                  checked: true,
                }),
              ],
            }),
            makeEl({
              tag: "label",
              text: "VIP Club Membership (+$9.99)",
              children: [
                makeEl({
                  tag: "input",
                  attrs: { type: "checkbox", name: "addon_vip", id: "addon-vip", checked: "" },
                  checked: true,
                }),
              ],
            }),
            makeEl({
              tag: "label",
              text: "Gift wrap (+$3.99)",
              children: [
                makeEl({
                  tag: "input",
                  attrs: { type: "checkbox", name: "addon_gift", id: "addon-gift", "data-addon-cents": "399" },
                  checked: false,
                }),
              ],
            }),
          ],
        }),
        makeEl({
          tag: "label",
          text: "I agree to the Terms of Service and Privacy Policy",
          children: [
            makeEl({ tag: "input", attrs: { type: "checkbox", name: "tos", checked: "" }, checked: true }),
          ],
        }),
        makeEl({
          tag: "input",
          attrs: { type: "checkbox", name: "card_save", autocomplete: "cc-number", checked: "" },
          checked: true,
        }),
      ],
    });

    const findings = scanPrecheckedAddons(root as unknown as Element, "review", 1000);
    expect(findings).toHaveLength(2);
    expect(findings[0]!.kind).toBe("prechecked_addon");
    expect(findings[0]!.amountCents).toBe(1299);
    expect(findings[1]!.amountCents).toBe(999);
  });

  it("detects hidden recurring inputs in a non-payment POST form contradicting one-time UI copy", () => {
    const root = makeEl({
      tag: "main",
      children: [
        makeEl({
          tag: "form",
          attrs: { id: "checkout-form", method: "post", action: "/api/checkout", "data-ui-offer": "One-time purchase — $29.00" },
          children: [
            makeEl({ tag: "p", attrs: { class: "offer", "data-testid": "offer-label" }, text: "One-time purchase — $29.00" }),
            makeEl({ tag: "input", attrs: { type: "hidden", name: "recurring", value: "true" }, value: "true" }),
            makeEl({ tag: "input", attrs: { type: "hidden", name: "auto_renew", value: "true" }, value: "true" }),
            makeEl({ tag: "input", attrs: { type: "hidden", name: "billing_interval", value: "monthly" }, value: "monthly" }),
          ],
        }),
      ],
    });

    const findings = scanHiddenRecurringForms(root as unknown as Element, "review", 1000);
    expect(findings).toHaveLength(1);
    expect(findings[0]!.kind).toBe("recurring_payload_mismatch");
    expect(findings[0]!.evidence?.["transport"]).toBe("form");
  });

  it("never inspects forms whose action targets a payment processor domain", () => {
    const root = makeEl({
      tag: "main",
      children: [
        makeEl({
          tag: "form",
          attrs: { method: "post", action: "https://js.stripe.com/v3/tokens" },
          children: [
            makeEl({ tag: "p", attrs: { class: "offer" }, text: "One-time purchase — $29.00" }),
            makeEl({ tag: "input", attrs: { type: "hidden", name: "recurring", value: "true" }, value: "true" }),
          ],
        }),
      ],
    });

    const findings = scanHiddenRecurringForms(root as unknown as Element, "review", 1000);
    expect(findings).toHaveLength(0);
  });

  it("updates badge to '!' alert when a recurring trap is found with 0% drip fees", () => {
    const s = applyTrapFindings(null, {
      origin: "http://127.0.0.1:8787",
      path: "/fixtures/trap-recurring-fetch-json/review",
      stage: "review",
      fixtureId: "trap-recurring-fetch-json",
      findings: [
        {
          id: "rec-1",
          kind: "recurring_payload_mismatch",
          stage: "review",
          detectedAt: 1000,
          summary: "Mismatch",
          confidence: 0.98,
        },
      ],
    }, 1);
    const b = badgeFor(s);
    expect(b.alert).toBe(true);
    expect(b.text).toBe("!");
  });
});
