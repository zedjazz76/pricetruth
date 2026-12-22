import { describe, it, expect } from "vitest";
import {
  parseCountdownSeconds,
  parseTimestampMs,
  findCountdownElements,
  inspectClientTimerStorage,
  classifyTimer,
} from "../../src/content/urgency_verifier";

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


describe("urgency_verifier: parsing & DOM discovery", () => {
  it("parses MM:SS, HH:MM:SS, HHH:MM:SS, and Xd Xh Xm Xs countdown formats", () => {
    expect(parseCountdownSeconds("Your deal expires in 14:59")).toBe(14 * 60 + 59);
    expect(parseCountdownSeconds("01:05:10")).toBe(3600 + 300 + 10);
    expect(parseCountdownSeconds("584:08:12")).toBe(584 * 3600 + 8 * 60 + 12);
    expect(parseCountdownSeconds("Ends in 2d 03h 15m 20s")).toBe(2 * 86400 + 3 * 3600 + 15 * 60 + 20);
    expect(parseCountdownSeconds("No timer here")).toBeNull();
  });

  it("parses epoch ms, epoch s, and ISO timestamps", () => {
    expect(parseTimestampMs("1766412000000")).toBe(1766412000000);
    expect(parseTimestampMs("1766412000")).toBe(1766412000000);
    expect(parseTimestampMs("2027-01-15T18:00:00.000Z")).toBe(Date.parse("2027-01-15T18:00:00.000Z"));
    expect(parseTimestampMs("not-a-date")).toBeNull();
  });

  it("finds active countdown timers in DOM", () => {
    const root = makeEl({
      tag: "main",
      children: [
        makeEl({
          tag: "div",
          attrs: { class: "timer", id: "countdown", role: "timer" },
          text: "Your deal expires in 14:58",
        }),
      ],
    });
    const found = findCountdownElements(root as unknown as Element);
    expect(found.length).toBeGreaterThanOrEqual(1);
    expect(found[0]!.remainingSeconds).toBe(14 * 60 + 58);
  });
});

describe("urgency_verifier: deterministic classification", () => {
  it("classifies a timer whose deadline jumps forward on reload as verified_fake_client_reset", () => {
    const t1 = 1_700_000_000_000;
    const t2 = t1 + 4000;
    const res = classifyTimer({
      displayedRemainingMs: 899_000,
      observedAtMs: t2,
      previousObservations: [
        { observedAtMs: t1, remainingMs: 899_000, impliedDeadlineMs: t1 + 899_000, path: "/product" },
      ],
      matchingClientStorage: null,
    });
    expect(res.verdict).toBe("verified_fake_client_reset");
  });

  it("classifies a timer backed by a freshly written localStorage deadline as verified_fake_client_reset", () => {
    const now = 1_700_000_000_000;
    const deadline = now + 899_000;
    const freshWrites = new Map([
      ["local:promo_deadline", { storage: "local" as const, deadlineMs: deadline, existedBeforeLoad: false }],
    ]);
    const match = inspectClientTimerStorage([["promo_deadline", String(deadline)]], [], "", now, 899_000, freshWrites);
    expect(match).not.toBeNull();
    expect(match!.freshlyWrittenOnLoad).toBe(true);

    const res = classifyTimer({
      displayedRemainingMs: 899_000,
      observedAtMs: now,
      previousObservations: [],
      matchingClientStorage: match,
    });
    expect(res.verdict).toBe("verified_fake_client_reset");
  });

  it("classifies a monotonically decreasing fixed deadline with no client storage as server_backed", () => {
    const fixedDeadline = Date.parse("2027-01-15T18:00:00.000Z");
    const t1 = fixedDeadline - 500_000_000;
    const t2 = t1 + 3000;
    const res = classifyTimer({
      displayedRemainingMs: fixedDeadline - t2,
      observedAtMs: t2,
      previousObservations: [
        { observedAtMs: t1, remainingMs: fixedDeadline - t1, impliedDeadlineMs: fixedDeadline, path: "/product" },
      ],
      matchingClientStorage: null,
    });
    expect(res.verdict).toBe("server_backed");
  });

  it("classifies an explicit fixed server-provided deadline with no client storage as server_backed", () => {
    const now = 1_700_000_000_000;
    const res = classifyTimer({
      displayedRemainingMs: 86_400_000,
      observedAtMs: now,
      previousObservations: [],
      matchingClientStorage: null,
      hasExplicitServerDeadline: true,
    });
    expect(res.verdict).toBe("server_backed");
  });

  it("returns indeterminate on a single load with no client storage and no explicit deadline", () => {
    const now = 1_700_000_000_000;
    const res = classifyTimer({
      displayedRemainingMs: 899_000,
      observedAtMs: now,
      previousObservations: [],
      matchingClientStorage: null,
    });
    expect(res.verdict).toBe("indeterminate");
  });
});
