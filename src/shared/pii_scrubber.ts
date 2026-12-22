/**
 * PriceTruth strict deterministic PII scrubber (Milestone 4).
 *
 * Strips buyer / session PII from every string that ends up in a Share Drip-Fee Card or an
 * FTC / State AG / chargeback Evidence Bundle:
 *   emails, street addresses / PO boxes / city-state-ZIP, phone numbers, order / confirmation /
 *   invoice / tracking IDs, session tokens / JWTs / UUIDs / hex tokens / token query params,
 *   card numbers and masked / last-4 card patterns, and buyer names (explicit knownBuyerNames
 *   plus structural "Bill to: ..." / "Ship to: ..." / "Customer: ..." / "Name: ..." /
 *   "Hello, ..." / "Signed in as ..." patterns).
 *
 * Pure, synchronous, regex/structural only. No network, no storage, no randomness.
 * Output text is XML/HTML-escaped by default so it can be embedded in SVG/HTML safely.
 */

export interface ScrubOptions {
  /** Buyer names known from the checkout context (explicit redaction list). */
  knownBuyerNames?: readonly string[];
  /** XML/HTML-escape the output (default true). */
  escapeHtml?: boolean;
  /** Replacement marker (default "[REDACTED]"). */
  marker?: string;
  /** Object keys whose string values are structural identifiers and must be kept verbatim (e.g. "sha256"). */
  preserveKeys?: readonly string[];
}

export interface ScrubResult {
  text: string;
  /** Number of redactions applied (before escaping). */
  redactions: number;
  /** Categories that triggered at least one redaction. */
  categories: string[];
}

const DEFAULT_MARKER = "[REDACTED]";

/** Escape text for safe inclusion in XML/HTML text nodes and quoted attributes. */
export function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Domain-only merchant identifier: hostname, lower-case, no scheme, port, path, query or fragment. */
export function domainOnly(originOrUrl: string): string {
  const raw = (originOrUrl || "").trim();
  if (!raw) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : "http://" + raw);
    return u.hostname.toLowerCase();
  } catch {
    return raw
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
      .split(/[/?#]/)[0]!
      .replace(/:\d+$/, "")
      .toLowerCase();
  }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const STREET_SUFFIX =
  "(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Lane|Ln|Drive|Dr|Court|Ct|Way|Place|Pl|Terrace|Ter|Circle|Cir|Parkway|Pkwy|Highway|Hwy|Square|Sq|Trail|Trl|Loop|Row|Alley|Plaza|Plz)\\.?";
const UNIT =
  "(?:\\s*,?\\s*(?:Apt|Apartment|Suite|Ste|Unit|Bldg|Building|Floor|Fl)\\.?\\s*#?\\s*[A-Za-z0-9-]+|\\s*#\\s*[A-Za-z0-9-]+)?";

interface Rule {
  category: string;
  re: RegExp;
  /** Replacement; may reference groups. "$M" is replaced by the marker. */
  repl: string;
}

const RULES: Rule[] = [
  // ---- tokens / secrets (before anything that could split them)
  { category: "jwt", re: /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g, repl: "$M" },
  {
    category: "query_token",
    re: /([?&#;,\s"'(]|^)((?:access[_-]?token|refresh[_-]?token|id[_-]?token|session[_-]?id|sessionid|session|token|sid|auth|authorization|api[_-]?key|apikey|key|secret|signature|sig|nonce|csrf|xsrf)=)([^&#\s"'<>)\]]+)/gi,
    repl: "$1$2$M",
  },
  {
    category: "kv_token",
    re: /\b((?:access[_-]?token|refresh[_-]?token|session[_-]?id|session[_-]?token|session|token|sid|auth|api[_-]?key|secret|csrf[_-]?token))\s*:\s*["']?([A-Za-z0-9._\-+/=]{6,})["']?/gi,
    repl: "$1: $M",
  },
  { category: "bearer", re: /\bBearer\s+[A-Za-z0-9._\-+/=]{6,}/gi, repl: "Bearer $M" },
  { category: "uuid", re: /\b\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?\b/gi, repl: "$M" },
  { category: "hex_token", re: /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{16,}\b/gi, repl: "$M" },
  { category: "hex_token", re: /\b[0-9a-f]{32,}\b/gi, repl: "$M" },

  // ---- email
  { category: "email", re: /[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, repl: "$M" },
  {
    category: "email",
    re: /\b[A-Za-z0-9._%+'-]+\s*(?:\[at\]|\(at\))\s*[A-Za-z0-9-]+(?:\s*(?:\[dot\]|\(dot\))\s*[A-Za-z]{2,})+/gi,
    repl: "$M",
  },

  // ---- phone numbers (BEFORE masked-card rules: "0192 •••• 8831" must not be eaten as "last 4")
  { category: "phone", re: /(?:\+\d{1,3}[\s.-]?)?\(\d{2,4}\)[\s.-]?\d{3,4}(?:[\s.-]?\d{2,4})?\b/g, repl: "$M" },
  { category: "phone", re: /\+\d{1,3}(?:[\s.-]?\d){6,14}\b/g, repl: "$M" },
  { category: "phone", re: /(?<![\d.$])\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b/g, repl: "$M" },
  { category: "phone", re: /(?<![\d.$])\b\d{3}[\s.-]\d{4}\b/g, repl: "$M" },
  {
    category: "phone",
    re: /\b(?:phone|tel|telephone|mobile|cell|fax)\s*(?:no\.?|number|#)?\s*[:#]?\s*\+?\d[\d\s().-]{5,}\d/gi,
    repl: "$M",
  },

  // ---- payment cards
  { category: "card", re: /\b\d{4}[-\s]?(?:[xX*\u2022\u00b7]{4})[-\s]?(?:[xX*\u2022\u00b7]{4})[-\s]?\d{3,4}\b/g, repl: "$M" },
  { category: "card", re: /\b\d{4}[-\s]?(?:[xX*\u2022\u00b7]{2,6})[-\s]?\d{3,5}\b/g, repl: "$M" },
  { category: "card", re: /(?:[xX*\u2022\u00b7]{2,}[-\s]?){1,4}\d{3,4}\b/g, repl: "$M" },
  {
    category: "card",
    re: /\b((?:ending|ends)\s+(?:in|with)|last\s*(?:4|four)(?:\s*digits)?|card\s*(?:no\.?|number|#)?)\s*[:#]?\s*\d{3,4}\b/gi,
    repl: "$1 $M",
  },
  { category: "card", re: /\b(?:\d[ -]?){12,18}\d\b/g, repl: "$M" },

  // ---- order / confirmation / invoice / tracking identifiers
  {
    category: "order_id",
    re: /\b(order|confirmation|invoice|tracking|receipt|reference|transaction|booking|reservation)\s*(?:id|no\.?|number|code|#)?\s*[:#]?\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{2,}\b/gi,
    repl: "$1 $M",
  },
  { category: "order_id", re: /#\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,}\b/gi, repl: "#$M" },
  {
    category: "order_id",
    re: /\b(?:ORD|ORDER|INV|CONF|CN|TRK|TXN|REF|RMA)[-_#]?(?=[A-Z0-9-]*\d)[A-Z0-9]+(?:-[A-Z0-9]+)*\b/gi,
    repl: "$M",
  },
  { category: "order_id", re: /\b1Z[0-9A-Z]{16}\b/g, repl: "$M" },

  // ---- addresses
  {
    category: "address",
    re: new RegExp("\\b\\d{1,6}[A-Za-z]?\\s+(?:[A-Za-z0-9.'-]+\\s+){0,4}?" + STREET_SUFFIX + "(?![A-Za-z])" + UNIT, "g"),
    repl: "$M",
  },
  { category: "address", re: /\bP\.?\s*O\.?\s*Box\s*#?\s*\d+\b/gi, repl: "$M" },
  // City that trails a redacted street address ("[REDACTED], Testville").
  {
    category: "address",
    re: /(\[REDACTED\]),\s*[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}(?=(?:\s+[A-Z]{2}\b)|\s*(?:[,;.|)\n<]|$))/g,
    repl: "$1, $M",
  },
  {
    category: "address",
    re: /\b[A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3},\s*(?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]|DC)\.?\s+\d{5}(?:-\d{4})?\b/g,
    repl: "$M",
  },
  {
    category: "address",
    re: /\b(city|state|zip|zipcode|zip code|postal code|postcode)\s*[:#]\s*[A-Za-z0-9 ,-]{2,40}/gi,
    repl: "$1: $M",
  },
  // Trailing "STATE ZIP" / "STATE ZIP+4" left after the street + city were redacted
  // ("[REDACTED], [REDACTED], WA 98107"), or standing alone ("WA 98107-1234").
  {
    category: "address",
    re: /(^|[\s,(;:])(?:A[LKZR]|C[AOT]|D[EC]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY]|DC)\.?\s+\d{5}(?:-\d{4})?\b/g,
    repl: "$1$M",
  },

  // ---- structural buyer names
  {
    category: "name",
    re: /\b((?:bill(?:ing)?|ship(?:ping)?|deliver(?:y)?|sold)\s+to|customer(?:\s+name)?|buyer(?:\s+name)?|recipient(?:\s+name)?|account(?:\s+holder|\s+name)?|cardholder(?:\s+name)?|full\s+name|first\s+name|last\s+name|name|contact)\s*[:\-]\s*([^\n,;|<>()]{2,60}?)(?=\s*(?:[,;|<>()\n]|$|\s{2,}|\s+(?:email|e-mail|phone|order|address)\b))/gi,
    repl: "$1: $M",
  },
  {
    category: "name",
    re: /\b(hello|hi|hey|welcome(?:\s+back)?|signed\s+in\s+as|logged\s+in\s+as)\s*,?\s+([A-Z][\p{L}'’\-]+(?:\s+[A-Z][\p{L}'’\-]+){0,3})/giu,
    repl: "$1 $M",
  },
  // "for <Name>" cues: "Order for Alex Tester", "Receipt for Marcus O'Connor", "Prepared for Dr. Elena Vance".
  // The captured name must be Capitalized (case-sensitive), so "for shopping" / "for 2 items" never match.
  {
    category: "name",
    re: /\b((?:[Oo]rder|[Rr]eceipt|[Ii]nvoice|[Dd]elivery|[Ss]hipment|[Pp]ackage|[Pp]urchase|[Bb]ooking|[Rr]eservation|[Tt]icket|[Tt]ickets|[Pp]repared|[Ii]ssued|[Bb]illed|[Ss]old|[Mm]ade|[Aa]ccount)\s+[Ff]or)\s+((?:(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof|Sir|Madam)\.?\s+)?\p{Lu}[\p{L}'’\-]+(?:\s+\p{Lu}[\p{L}'’\-]+){1,3})(?![\p{L}])/gu,
    repl: "$1 $M",
  },
  // Honorific + name anywhere: "Dr. Elena Vance", "Mr. John Smith", "Prof. Jean-Luc Picard".
  {
    category: "name",
    re: /\b(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof)\.\s*\p{Lu}[\p{L}'’\-]+(?:\s+\p{Lu}[\p{L}'’\-]+){0,3}(?![\p{L}])/gu,
    repl: "$M",
  },
];

function applyRule(text: string, rule: Rule, marker: string, hit: (c: string) => void): string {
  return text.replace(rule.re, (...args: unknown[]) => {
    hit(rule.category);
    const groups = args.slice(0, -2) as string[];
    return rule.repl.replace(/\$M|\$(\d)/g, (_m, g: string | undefined) => (g ? (groups[Number(g)] ?? "") : marker));
  });
}

function scrubKnownNames(text: string, names: readonly string[], marker: string, hit: (c: string) => void): string {
  let out = text;
  const variants = new Set<string>();
  for (const n of names) {
    const t = (n || "").trim();
    if (t.length < 2) continue;
    variants.add(t);
    for (const part of t.split(/\s+/)) if (part.length >= 3) variants.add(part);
  }
  // Longest first so "Alex Tester" is replaced before "Alex".
  for (const v of [...variants].sort((a, b) => b.length - a.length)) {
    const re = new RegExp("(?<![\\p{L}\\p{N}])" + escapeRegExp(v) + "(?![\\p{L}\\p{N}])", "giu");
    out = out.replace(re, () => {
      hit("name");
      return marker;
    });
  }
  return out;
}

/** Scrub a plain string and report redaction stats. Result is NOT escaped. */
export function scrubPiiTextDetailed(input: string, options: ScrubOptions = {}): ScrubResult {
  const marker = options.marker ?? DEFAULT_MARKER;
  let text = typeof input === "string" ? input : String(input ?? "");
  let redactions = 0;
  const cats = new Set<string>();
  const hit = (c: string): void => {
    redactions++;
    cats.add(c);
  };
  // Emails first: a known buyer name is often the local part of the buyer's email address.
  for (const rule of RULES) if (rule.category === "email") text = applyRule(text, rule, marker, hit);
  if (options.knownBuyerNames?.length) text = scrubKnownNames(text, options.knownBuyerNames, marker, hit);
  for (const rule of RULES) {
    if (rule.category === "email") continue;
    text = applyRule(text, rule, marker, hit);
  }
  // Collapse runs of adjacent markers ("[REDACTED] [REDACTED]") for tidy output.
  const esc = escapeRegExp(marker);
  text = text.replace(new RegExp(esc + "(?:[\\s,]+" + esc + ")+", "g"), marker);
  return { text, redactions, categories: [...cats] };
}

/** Scrub a string; XML/HTML-escaped unless options.escapeHtml === false. */
export function scrubPiiText(input: string, options: ScrubOptions = {}): string {
  const r = scrubPiiTextDetailed(input, options);
  return options.escapeHtml === false ? r.text : escapeXml(r.text);
}

const NAME_STOPWORDS = new Set(
  [
    "order", "summary", "total", "subtotal", "fee", "fees", "tax", "shipping", "service", "payment", "checkout", "review", "cart", "details", "information", "info",
    "address", "email", "phone", "contact", "standard", "express", "delivery", "item", "items", "price", "card", "credit", "billing", "method", "plan", "membership", "protection",
    "warranty", "gift", "wrap", "club", "vip", "the", "and", "your", "our", "new", "customer", "guest", "account", "us", "here", "back", "to", "in", "free", "sale",
  ].map((w) => w.toLowerCase()),
);

function plausibleName(n: string): boolean {
  const parts = n.trim().split(/\s+/);
  if (parts.length < 1 || parts.length > 4) return false;
  if (!parts.every((p) => /^\p{Lu}[\p{L}'’-]*$/u.test(p))) return false;
  if (parts.some((p) => HONORIFIC_WORDS.has(p.toLowerCase().replace(/\.$/, "")))) return false;
  return !parts.some((p) => NAME_STOPWORDS.has(p.toLowerCase()));
}

const HONORIFIC = "(?:(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof|Sir|Madam)\\.?\\s+)";
const NAME_WORD = "\\p{Lu}[\\p{L}'’-]+";
/** Optional honorific followed by 1-4 capitalized name words (apostrophes / hyphens allowed). */
const NAME_PHRASE = "(?:" + HONORIFIC + ")?" + NAME_WORD + "(?:\\s+" + NAME_WORD + "){0,3}";
const HONORIFIC_WORDS = new Set(["dr", "mr", "mrs", "ms", "miss", "mx", "prof", "sir", "madam"]);

/** Strip a leading honorific ("Dr. Elena Vance" -> "Elena Vance"). */
function stripHonorific(n: string): string {
  return n.replace(/^(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof|Sir|Madam)\.?\s+/u, "").trim();
}

const DISCOVERY: RegExp[] = [
  // Structural labels: "Bill to: Jane Doe", "Customer: Dr. Elena Vance", "Account: ...", "Recipient: ..."
  new RegExp(
    "\\b(?:(?:bill(?:ing)?|ship(?:ping)?|deliver(?:y)?|sold)\\s+to|customer(?:\\s+name)?|buyer(?:\\s+name)?|recipient(?:\\s+name)?|account(?:\\s+holder|\\s+name)?|cardholder(?:\\s+name)?|full\\s+name|name)\\s*[:\\-]\\s*(" +
      NAME_PHRASE +
      ")",
    "giu",
  ),
  // Greetings: "Hello, Sam Rivera", "Signed in as Jordan Smith"
  new RegExp(
    "\\b(?:hello|hi|hey|welcome(?:\\s+back)?|signed\\s+in\\s+as|logged\\s+in\\s+as)\\s*,?\\s+(" + NAME_PHRASE + ")",
    "giu",
  ),
  // "for <Name>" cues: "Order for Alex Tester", "Receipt for Marcus O'Connor", "Prepared for Dr. Elena Vance".
  // Case-sensitive on the name so "for shopping" is ignored.
  new RegExp(
    "\\b(?:[Oo]rder|[Rr]eceipt|[Ii]nvoice|[Dd]elivery|[Ss]hipment|[Pp]ackage|[Pp]urchase|[Bb]ooking|[Rr]eservation|[Tt]icket|[Tt]ickets|[Pp]repared|[Ii]ssued|[Bb]illed|[Ss]old|[Mm]ade|[Aa]ccount)\\s+[Ff]or\\s+(" +
      NAME_PHRASE +
      ")",
    "gu",
  ),
  // Honorific anywhere: "Dr. Elena Vance", "Mr. John Smith".
  new RegExp("\\b(?:Dr|Mr|Mrs|Ms|Miss|Mx|Prof)\\.\\s*(" + NAME_WORD + "(?:\\s+" + NAME_WORD + "){0,3})", "gu"),
  // Buyer block: a capitalized full name on its own line directly followed by an email address,
  // a street address or a "City, ST ZIP" line (plain text or separated by <br> / newlines).
  new RegExp(
    "(?:^|[>\\n])\\s*(" +
      NAME_PHRASE +
      ")\\s*(?:<br\\s*\\/?>|\\n|\\s{2,})\\s*(?=[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+\\.[A-Za-z]{2,}|\\d{1,6}[A-Za-z]?\\s+[A-Za-z]|\\[REDACTED\\])",
    "giu",
  ),
];

/**
 * Discover buyer names from structural context (labels, greetings, buyer blocks) so that bare
 * occurrences of the same name elsewhere (e.g. a plain "Alex Tester" line) are redacted too.
 */
export function discoverBuyerNames(texts: readonly string[]): string[] {
  const found = new Set<string>();
  for (const t of texts) {
    if (!t) continue;
    for (const re of DISCOVERY) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(t))) {
        const n = stripHonorific((m[1] ?? "").trim());
        if (n && plausibleName(n)) found.add(n);
        if (m.index === re.lastIndex) re.lastIndex++;
      }
    }
  }
  return [...found];
}

function collectStrings(v: unknown, out: string[]): void {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) collectStrings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v as Record<string, unknown>)) collectStrings(x, out);
}

/** Discover buyer names anywhere inside an object/array of strings. */
export function discoverBuyerNamesInObject(obj: unknown): string[] {
  const all: string[] = [];
  collectStrings(obj, all);
  return discoverBuyerNames(all);
}

const DEFAULT_PRESERVE_KEYS = ["sha256", "integritySha256", "algorithm", "canonicalization"];

/**
 * Deep-scrub every string in an object/array (and object keys). Returns a new structure.
 * Numbers, booleans and null are kept. Strings are XML/HTML-escaped unless escapeHtml === false.
 */
export function scrubPiiObject<T>(obj: T, options: ScrubOptions = {}): T {
  const preserve = new Set([...(options.preserveKeys ?? []), ...DEFAULT_PRESERVE_KEYS]);
  // Discover buyer names across ALL string values first, so a bare "Elena Vance" in one field is
  // redacted when another field says "Customer: Dr. Elena Vance".
  const discovered = discoverBuyerNamesInObject(obj);
  if (discovered.length) options = { ...options, knownBuyerNames: [...(options.knownBuyerNames ?? []), ...discovered] };
  const seen = new WeakSet<object>();
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "string") {
      if (key !== undefined && preserve.has(key)) return v;
      return scrubPiiText(v, options);
    }
    if (v === null || typeof v !== "object") return v;
    if (seen.has(v as object)) return null;
    seen.add(v as object);
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const sk = preserve.has(k) ? k : scrubPiiText(k, options);
      out[sk] = walk(val, k);
    }
    return out;
  };
  return walk(obj) as T;
}
