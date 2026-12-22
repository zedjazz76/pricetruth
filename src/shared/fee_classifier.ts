/**
 * Deterministic tax vs. shipping vs. junk-fee classifier (Milestone 2).
 * Pure functions over rules/fee_taxonomy.json. No DOM, no network, no storage.
 */
import taxonomy from "../../rules/fee_taxonomy.json";
import type { FeeCategory } from "./types";

interface RawPattern {
  id: string;
  re: string;
  category?: FeeCategory;
}
interface RawGroup {
  group: string;
  category: FeeCategory;
  patterns: RawPattern[];
}
export interface FeeTaxonomy {
  version: number;
  categories: Record<string, { junk: boolean }>;
  precedence: string[];
  rules: RawGroup[];
}

export const TAXONOMY = taxonomy as unknown as FeeTaxonomy;

interface CompiledRule {
  id: string;
  group: string;
  category: FeeCategory;
  re: RegExp;
}

const COMPILED: CompiledRule[] = (() => {
  const byGroup = new Map(TAXONOMY.rules.map((g) => [g.group, g]));
  const order = [...TAXONOMY.precedence, ...TAXONOMY.rules.map((g) => g.group).filter((g) => !TAXONOMY.precedence.includes(g))];
  const out: CompiledRule[] = [];
  for (const g of order) {
    const grp = byGroup.get(g);
    if (!grp) continue;
    for (const p of grp.patterns) {
      out.push({ id: p.id, group: grp.group, category: p.category ?? grp.category, re: new RegExp(p.re, "i") });
    }
  }
  return out;
})();

/** Lowercase, '&' -> 'and', punctuation -> space, collapse whitespace. Keeps letters, digits, %, parentheses. */
export function normalizeLabel(label: string): string {
  return (label || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[\u2010-\u2015]/g, " ")
    .replace(/[^a-z0-9%()\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export interface ClassifyOptions {
  /** Structural hint from the DOM (e.g. data-line-kind="item" or a product row). */
  kindHint?: FeeCategory;
}

export interface Classification {
  label: string;
  normalized: string;
  category: FeeCategory;
  junk: boolean;
  classifiedBy: string;
}

export function isJunkCategory(c: FeeCategory): boolean {
  return TAXONOMY.categories[c]?.junk === true;
}

const FEE_WORDS = /\b(fee|fees|charge|charges|surcharge|levy)\b/;

export function classifyLineItem(label: string, _amountCents?: number | null, opts: ClassifyOptions = {}): Classification {
  const normalized = normalizeLabel(label);
  for (const rule of COMPILED) {
    if (rule.re.test(normalized)) {
      return { label, normalized, category: rule.category, junk: isJunkCategory(rule.category), classifiedBy: rule.id };
    }
  }
  if (opts.kindHint) {
    return { label, normalized, category: opts.kindHint, junk: isJunkCategory(opts.kindHint), classifiedBy: "hint." + opts.kindHint };
  }
  // Unmatched labels that talk about a fee/charge are treated as junk drip fees (conservative for the consumer);
  // multi-word product names are items; anything else is unknown.
  if (FEE_WORDS.test(normalized)) {
    return { label, normalized, category: "junk_fee", junk: true, classifiedBy: "fallback.fee_word" };
  }
  if (normalized && !/\d/.test(normalized) && normalized.split(" ").length >= 2 && !/\bline\b/.test(normalized)) {
    return { label, normalized, category: "item", junk: false, classifiedBy: "fallback.product_name" };
  }
  if (normalized.split(" ").length >= 3) {
    return { label, normalized, category: "item", junk: false, classifiedBy: "fallback.product_name" };
  }
  return { label, normalized, category: "unknown", junk: false, classifiedBy: "fallback.unknown" };
}

export function classifyLabel(label: string, opts: ClassifyOptions = {}): FeeCategory {
  return classifyLineItem(label, null, opts).category;
}

/**
 * Parse a displayed money string into integer cents.
 * Handles $, USD, EUR symbols, thousands separators, EU decimal commas, negatives (-, U+2212, parentheses), and "Free".
 */
export function parseMoneyToCents(text: string | null | undefined): number | null {
  if (text === null || text === undefined) return null;
  let s = String(text).replace(/\u00a0/g, " ").trim();
  if (!s) return null;
  if (/^free$/i.test(s)) return 0;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  if (/[-\u2212\u2013]/.test(s.replace(/[\d.,\s]/g, "").slice(0, 3)) || /^\s*[-\u2212]/.test(s)) negative = true;
  const m = /\d[\d.,\s]*\d|\d/.exec(s);
  if (!m) return null;
  let num = m[0].replace(/\s/g, "");
  const lastComma = num.lastIndexOf(",");
  const lastDot = num.lastIndexOf(".");
  if (lastComma >= 0 && lastComma > lastDot) {
    const frac = num.length - lastComma - 1;
    if (lastDot < 0 && frac === 3 && /^\d{1,3}(,\d{3})+$/.test(num)) {
      num = num.replace(/,/g, ""); // thousands separators
    } else if (frac >= 1 && frac <= 2) {
      num = num.slice(0, lastComma).replace(/[.,]/g, "") + "." + num.slice(lastComma + 1);
    } else {
      num = num.replace(/,/g, "");
    }
  } else {
    num = num.replace(/,/g, "");
  }
  const v = Number(num);
  if (!Number.isFinite(v)) return null;
  const cents = Math.round(v * 100);
  return negative ? -cents : cents;
}
