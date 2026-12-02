// Shared by sff-fetch (inside agent sandboxes) and the orchestrator's citation validator,
// so "the quote appears on the page" is checked against exactly the text the agent saw.
// Plain ESM, no dependencies: it is uploaded into sandboxes as-is.

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', mdash: "—", ndash: "–", hellip: "…" };

/** Readable text from an HTML (or plain-text) document. */
export function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|br)>|<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Normalization used for quote matching: case, whitespace, curly quotes and dashes don't matter. */
export function normalizeForMatch(s) {
  return s
    .toLowerCase()
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/…/g, "...")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Hosts/paths agents must never fetch (spec §13: no Yelp, Google Maps reviews, Beli, or sites whose terms forbid it).
 * The sandbox firewall blocks the whole-host ones on paid plans; this list also covers path-level rules
 * (google.com/maps) that hostname filtering can't express.
 */
export const BLOCKED = [
  { host: /(^|\.)yelp\.[a-z.]+$/i, reason: "Yelp terms forbid scraping" },
  { host: /(^|\.)beliapp\.(com|co)$/i, reason: "Beli terms forbid scraping" },
  { host: /(^|\.)tripadvisor\.[a-z.]+$/i, reason: "Tripadvisor terms forbid scraping" },
  { host: /^maps\.google\.[a-z.]+$/i, reason: "Google Maps reviews are off limits" },
  { host: /^maps\.app\.goo\.gl$/i, reason: "Google Maps reviews are off limits" },
  { host: /(^|\.)google\.[a-z.]+$/i, path: /^\/maps(\/|$)/i, reason: "Google Maps reviews are off limits" },
];

export function blockedReason(url) {
  const u = new URL(url);
  for (const b of BLOCKED) {
    if (b.host.test(u.hostname) && (!b.path || b.path.test(u.pathname))) return b.reason;
  }
  return null;
}
