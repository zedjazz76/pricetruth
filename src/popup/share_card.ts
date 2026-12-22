/**
 * PriceTruth Milestone 4: 1-click anonymized "Share Drip-Fee Card" generator.
 *
 * Renders a crisp SVG receipt card entirely locally (system font stacks only: no external fonts,
 * images, stylesheets or URLs) and converts it to PNG with native Canvas 2D / OffscreenCanvas.
 * EVERY text input is passed through the deterministic PII scrubber (and XML-escaped) before SVG
 * serialization, so neither the SVG nor the rasterized PNG can carry buyer PII.
 */
import type { CheckoutSession, FeeCategory, ShareCardData, ShareCardLine, TrapFinding } from "../shared/types";
import { computeDripFeeRatioPct } from "../shared/funnel_state";
import { discoverBuyerNamesInObject, domainOnly, scrubPiiText, type ScrubOptions } from "../shared/pii_scrubber";

export const SHARE_CARD_FOOTER = "Verified 100% local \u00b7 Zero telemetry \u00b7 PriceTruth";
export const SHARE_CARD_WIDTH = 800;
/** Subtle Free-tier watermark (omitted on Pro cards). */
export const SHARE_CARD_FREE_WATERMARK = "pricetruth.org \u00b7 Free";

const SANS = "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";
const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, 'Liberation Mono', monospace";

export interface ShareCardBuildOptions {
  knownBuyerNames?: readonly string[];
  now?: Date;
}

export interface ShareCardRenderOptions extends ShareCardBuildOptions {
  /** Free tier: draw the subtle "pricetruth.org \u00b7 Free" watermark. Pro: false (clean card). Default false. */
  watermark?: boolean;
}

export function formatMoney(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return "\u2013";
  const sign = cents < 0 ? "-" : "";
  return sign + "$" + (Math.abs(cents) / 100).toFixed(2);
}

export function formatPct(pct: number): string {
  return (Math.round(pct * 10) / 10).toFixed(1);
}

/** Headline, e.g. "Listed $78.00 -> Checkout $114.60 \u2014 +46.9% hidden junk fees (excluding sales tax), caught by PriceTruth". */
export function buildHeadline(d: Pick<ShareCardData, "listedPriceCents" | "checkoutTotalCents" | "dripFeeRatioPct" | "junkFeesCents">): string {
  const listed = formatMoney(d.listedPriceCents);
  const checkout = formatMoney(d.checkoutTotalCents);
  if (d.junkFeesCents > 0) {
    return "Listed " + listed + " -> Checkout " + checkout + " \u2014 +" + formatPct(d.dripFeeRatioPct) + "% hidden junk fees (excluding sales tax), caught by PriceTruth";
  }
  return "Listed " + listed + " -> Checkout " + checkout + " \u2014 no hidden junk fees detected (sales tax excluded), verified by PriceTruth";
}

function trapBadge(f: TrapFinding): string | null {
  switch (f.kind) {
    case "prechecked_addon":
      return "Pre-checked add-on" + (typeof f.amountCents === "number" ? " (+" + formatMoney(f.amountCents) + ")" : "");
    case "recurring_payload_mismatch":
      return "Recurring-consent mismatch (UI vs payload)";
    case "fake_urgency_timer":
      return f.timerVerdict === "verified_fake_client_reset" ? "Verified-fake urgency timer (client-reset)" : null;
    default:
      return null;
  }
}

/** Build ShareCardData from a checkout session. Raw (unscrubbed) strings; scrubbing happens at render time. */
export function shareCardDataFromSession(session: CheckoutSession, opts: ShareCardBuildOptions = {}): ShareCardData {
  const listed = session.advertisedPriceCents ?? 0;
  const lines: ShareCardLine[] = session.lineItems
    .filter((l) => l.category !== "total" && l.category !== "subtotal")
    .map((l) => ({ label: l.label, amountCents: l.amountCents, category: l.category }));
  const badges: string[] = [];
  for (const f of session.findings) {
    const b = trapBadge(f);
    if (b && !badges.includes(b)) badges.push(b);
  }
  if (session.timerVerdict === "verified_fake_client_reset" && !badges.some((b) => b.startsWith("Verified-fake"))) {
    badges.push("Verified-fake urgency timer (client-reset)");
  }
  return {
    merchantDomain: domainOnly(session.origin),
    listedPriceCents: listed,
    checkoutTotalCents: session.currentTotalCents ?? listed,
    legitimateTaxCents: session.legitimateTaxCents,
    shippingCents: session.shippingCents,
    junkFeesCents: session.junkFeesCents,
    dripFeeRatioPct: computeDripFeeRatioPct(session.junkFeesCents, session.advertisedPriceCents),
    lines,
    findings: badges,
    generatedAtIso: (opts.now ?? new Date()).toISOString(),
    piiScrubbed: false,
  };
}

const CATEGORY_TAG: Record<FeeCategory, string> = {
  item: "item",
  statutory_tax: "tax",
  statutory_deposit: "deposit",
  shipping: "shipping",
  discount: "discount",
  junk_fee: "JUNK FEE",
  addon: "add-on",
  subtotal: "",
  total: "",
  unknown: "item",
};

/** Scrub + XML-escape a text value for SVG. */
function t(value: string, opts: ScrubOptions): string {
  return scrubPiiText(value ?? "", { ...opts, escapeHtml: true });
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 1) + "\u2026" : s;
}

/** Wrap a plain (unescaped) string into lines of at most `max` characters. */
function wrap(s: string, max: number): string[] {
  const words = s.split(/\s+/);
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= max) cur += " " + w;
    else {
      out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Render the Share Drip-Fee Card as a standalone SVG string.
 * All text is scrubbed and escaped before serialization.
 */
export function renderShareCardSvg(data: ShareCardData, opts: ShareCardRenderOptions = {}): string {
  const discovered = discoverBuyerNamesInObject({ d: data.merchantDomain, l: data.lines.map((l) => l.label), f: data.findings });
  const names = [...(opts.knownBuyerNames ?? []), ...discovered];
  const scrub: ScrubOptions = names.length ? { knownBuyerNames: names } : {};
  const W = SHARE_CARD_WIDTH;
  const pad = 36;

  const domain = t(domainOnly(data.merchantDomain), scrub);
  const headlineRaw = scrubPiiText(buildHeadline(data), { ...scrub, escapeHtml: false });
  const headlineLines = wrap(headlineRaw, 62).map((l) => t(l, { escapeHtml: false }));

  const rows: { label: string; amount: string; tag: string; junk: boolean }[] = [];
  for (const l of data.lines.slice(0, 12)) {
    rows.push({
      // Scrub BEFORE truncating so a cut-off address/phone can never leave a partial PII fragment.
      label: truncate(t(l.label, scrub), 48),
      amount: t(formatMoney(l.amountCents), scrub),
      tag: CATEGORY_TAG[l.category] ?? "",
      junk: l.category === "junk_fee",
    });
  }

  const badges = data.findings.slice(0, 6).map((b) => t(b, scrub));

  let y = 0;
  const parts: string[] = [];
  // Header band
  parts.push('<rect x="0" y="0" width="' + W + '" height="72" fill="#1f2a44"/>');
  parts.push('<text x="' + pad + '" y="45" font-family="' + SANS + '" font-size="28" font-weight="700" fill="#ffffff">PriceTruth</text>');
  parts.push('<text x="' + (W - pad) + '" y="44" text-anchor="end" font-family="' + SANS + '" font-size="16" fill="#c9d3ea">Share Drip-Fee Card</text>');

  y = 108;
  parts.push('<text x="' + pad + '" y="' + y + '" font-family="' + SANS + '" font-size="15" fill="#5b6475">Merchant</text>');
  parts.push('<text x="' + (pad + 90) + '" y="' + y + '" font-family="' + MONO + '" font-size="16" fill="#1d2330">' + domain + "</text>");
  const date = t((data.generatedAtIso || "").slice(0, 10), scrub);
  parts.push('<text x="' + (W - pad) + '" y="' + y + '" text-anchor="end" font-family="' + MONO + '" font-size="14" fill="#5b6475">' + date + "</text>");

  y += 40;
  const headlineColor = data.junkFeesCents > 0 ? "#b42318" : "#1a7f37";
  for (const line of headlineLines) {
    parts.push('<text x="' + pad + '" y="' + y + '" font-family="' + SANS + '" font-size="21" font-weight="700" fill="' + headlineColor + '">' + line + "</text>");
    y += 30;
  }

  // Summary boxes
  y += 8;
  const boxes: [string, string, boolean][] = [
    ["Advertised", formatMoney(data.listedPriceCents), false],
    ["Checkout total", formatMoney(data.checkoutTotalCents), false],
    ["Legit tax", formatMoney(data.legitimateTaxCents), false],
    ["Shipping", formatMoney(data.shippingCents), false],
    ["Junk fees", formatMoney(data.junkFeesCents), data.junkFeesCents > 0],
  ];
  const gap = 10;
  const bw = (W - pad * 2 - gap * (boxes.length - 1)) / boxes.length;
  boxes.forEach(([label, value, hot], i) => {
    const x = pad + i * (bw + gap);
    parts.push('<rect x="' + x.toFixed(1) + '" y="' + y + '" width="' + bw.toFixed(1) + '" height="64" rx="8" fill="' + (hot ? "#fdecea" : "#f3f5f9") + '" stroke="' + (hot ? "#f2b8b5" : "#dde1e8") + '"/>');
    parts.push('<text x="' + (x + 12).toFixed(1) + '" y="' + (y + 24) + '" font-family="' + SANS + '" font-size="13" fill="#5b6475">' + t(label, scrub) + "</text>");
    parts.push('<text x="' + (x + 12).toFixed(1) + '" y="' + (y + 50) + '" font-family="' + MONO + '" font-size="20" font-weight="700" fill="' + (hot ? "#b42318" : "#1d2330") + '">' + t(value, scrub) + "</text>");
  });
  y += 64 + 26;

  // Ratio line
  parts.push(
    '<text x="' + pad + '" y="' + y + '" font-family="' + SANS + '" font-size="16" fill="#1d2330">Drip-Fee Ratio: <tspan font-weight="700" fill="' + headlineColor + '">+' +
      t(formatPct(data.dripFeeRatioPct), scrub) +
      "%</tspan> (junk fees \u00f7 advertised price; statutory tax and shipping excluded)</text>",
  );
  y += 30;

  if (rows.length) {
    parts.push('<text x="' + pad + '" y="' + y + '" font-family="' + SANS + '" font-size="14" font-weight="700" fill="#5b6475">LINE ITEMS</text>');
    y += 10;
    for (const r of rows) {
      y += 26;
      parts.push('<line x1="' + pad + '" y1="' + (y + 8) + '" x2="' + (W - pad) + '" y2="' + (y + 8) + '" stroke="#eef0f4"/>');
      parts.push('<text x="' + pad + '" y="' + y + '" font-family="' + SANS + '" font-size="15" fill="' + (r.junk ? "#b42318" : "#1d2330") + '"' + (r.junk ? ' font-weight="700"' : "") + ">" + r.label + "</text>");
      parts.push('<text x="' + (W - pad - 110) + '" y="' + y + '" text-anchor="end" font-family="' + SANS + '" font-size="13" fill="' + (r.junk ? "#b42318" : "#5b6475") + '">' + t(r.tag, scrub) + "</text>");
      parts.push('<text x="' + (W - pad) + '" y="' + y + '" text-anchor="end" font-family="' + MONO + '" font-size="15" fill="' + (r.junk ? "#b42318" : "#1d2330") + '">' + r.amount + "</text>");
    }
    y += 20;
  }

  if (badges.length) {
    y += 26;
    parts.push('<text x="' + pad + '" y="' + y + '" font-family="' + SANS + '" font-size="14" font-weight="700" fill="#5b6475">DETECTED TRAPS</text>');
    y += 12;
    let bx = pad;
    let by = y;
    for (const b of badges) {
      const plainLen = b.replace(/&[a-z#0-9]+;/g, "x").length;
      const bwid = Math.min(W - pad * 2, 22 + plainLen * 7.6);
      if (bx + bwid > W - pad) {
        bx = pad;
        by += 36;
      }
      parts.push('<rect x="' + bx.toFixed(1) + '" y="' + by + '" width="' + bwid.toFixed(1) + '" height="28" rx="14" fill="#fff4d6" stroke="#f0c75e"/>');
      parts.push('<text x="' + (bx + 11).toFixed(1) + '" y="' + (by + 19) + '" font-family="' + SANS + '" font-size="13" font-weight="600" fill="#7a4b00">' + b + "</text>");
      bx += bwid + 8;
    }
    y = by + 28;
  }

  // Footer
  y += 28;
  parts.push('<line x1="0" y1="' + y + '" x2="' + W + '" y2="' + y + '" stroke="#dde1e8"/>');
  parts.push('<rect x="0" y="' + y + '" width="' + W + '" height="48" fill="#f6f7f9"/>');
  parts.push('<text x="' + W / 2 + '" y="' + (y + 30) + '" text-anchor="middle" font-family="' + SANS + '" font-size="14" fill="#3b4558">' + t(SHARE_CARD_FOOTER, scrub) + "</text>");
  if (opts.watermark) {
    parts.push('<text class="pt-free-watermark" x="' + (W - pad) + '" y="' + (y + 30) + '" text-anchor="end" font-family="' + SANS + '" font-size="11" fill="#9aa3b2" opacity="0.85">' + t(SHARE_CARD_FREE_WATERMARK, scrub) + "</text>");
  }
  const H = y + 48;

  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="PriceTruth Share Drip-Fee Card">' +
    "<title>PriceTruth Share Drip-Fee Card</title>" +
    '<rect x="0" y="0" width="' + W + '" height="' + H + '" fill="#ffffff"/>' +
    parts.join("") +
    "</svg>";
  return svg;
}

export interface PngResult {
  blob: Blob;
  width: number;
  height: number;
}

function svgDimensions(svg: string): { width: number; height: number } {
  const w = /\bwidth="(\d+(?:\.\d+)?)"/.exec(svg);
  const h = /\bheight="(\d+(?:\.\d+)?)"/.exec(svg);
  return { width: w ? Number(w[1]) : SHARE_CARD_WIDTH, height: h ? Number(h[1]) : 600 };
}

function loadSvgImage(svg: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("SVG rasterization failed"));
    };
    img.src = url;
  });
}

/**
 * Convert an SVG string to a PNG Blob using native browser Canvas 2D (OffscreenCanvas when available).
 * Local only: the SVG is loaded from an in-memory blob: URL.
 */
export async function renderShareCardPng(svgString: string, scale = 2): Promise<Blob> {
  const { width, height } = svgDimensions(svgString);
  const img = await loadSvgImage(svgString);
  const w = Math.round(width * scale);
  const h = Math.round(height * scale);
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D unavailable");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.convertToBlob({ type: "image/png" });
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encoding failed"))), "image/png");
  });
}
