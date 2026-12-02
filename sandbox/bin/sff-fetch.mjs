#!/usr/bin/env node
// sff-fetch <url> — the only way research agents may read a web page.
//
// Fetches the URL, refuses blocked sites and robots.txt-disallowed paths, saves a raw snapshot under the agent's
// evidence folder, appends a line to fetch-log.jsonl (url, time, status, sha256, snapshot path), and prints the
// page text. The orchestrator later accepts a citation only if its URL is in this log and its quote appears in
// the snapshot. Env: SFF_AGENT_DIR (evidence dir, required), SFF_AGENT_ID.
import { createHash } from "node:crypto";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import { join } from "node:path";
import { htmlToText, blockedReason } from "./extract.mjs";

const UA = "SFFoodFightsResearchBot/0.1 (demo; respects robots.txt)";
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_PRINT = 15_000;
const TIMEOUT_MS = 20_000;

const url = process.argv[2];
const dir = process.env.SFF_AGENT_DIR;
if (!url || !dir) {
  console.error("usage: SFF_AGENT_DIR=<dir> sff-fetch <url>");
  process.exit(2);
}

async function log(entry) {
  await appendFile(join(dir, "fetch-log.jsonl"), JSON.stringify(entry) + "\n");
}

async function robotsAllows(u) {
  try {
    const r = await fetch(new URL("/robots.txt", u), { headers: { "user-agent": UA }, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return true; // no robots.txt → allowed
    let applies = false;
    const disallow = [];
    const allow = [];
    for (const raw of (await r.text()).split("\n")) {
      const line = raw.replace(/#.*/, "").trim();
      const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
      if (!m) continue;
      const [, k, v] = m;
      if (k.toLowerCase() === "user-agent") applies = v === "*" || UA.toLowerCase().includes(v.toLowerCase());
      else if (applies && k.toLowerCase() === "disallow" && v) disallow.push(v);
      else if (applies && k.toLowerCase() === "allow" && v) allow.push(v);
    }
    const path = u.pathname + u.search;
    // Google-style robots matching: '*' = any run of characters, trailing '$' = end of path; longest match wins.
    const matches = (p) => {
      const anchored = p.endsWith("$");
      const body = (anchored ? p.slice(0, -1) : p).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
      return new RegExp(`^${body}${anchored ? "$" : ""}`).test(path);
    };
    const longest = (xs) => Math.max(-1, ...xs.filter(matches).map((p) => p.length));
    return longest(allow) >= longest(disallow);
  } catch {
    return true; // robots.txt unreachable → don't block on it
  }
}

const fetchedAt = new Date().toISOString();
let u;
try {
  u = new URL(url);
  if (!/^https?:$/.test(u.protocol)) throw new Error("only http(s) URLs");
} catch (e) {
  console.error(`sff-fetch: bad URL: ${e.message}`);
  process.exit(2);
}

const blocked = blockedReason(url);
if (blocked) {
  await log({ url, fetched_at: fetchedAt, ok: false, error: `blocked: ${blocked}`, agent: process.env.SFF_AGENT_ID });
  console.error(`sff-fetch: REFUSED — ${blocked}. Do not use this source; find another.`);
  process.exit(3);
}
if (!(await robotsAllows(u))) {
  await log({ url, fetched_at: fetchedAt, ok: false, error: "robots.txt disallows", agent: process.env.SFF_AGENT_ID });
  console.error("sff-fetch: REFUSED — robots.txt disallows this path. Find another source.");
  process.exit(3);
}

try {
  const res = await fetch(url, {
    headers: { "user-agent": UA, accept: "text/html,text/plain;q=0.9,*/*;q=0.5" },
    redirect: "follow",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const buf = Buffer.from(await res.arrayBuffer()).subarray(0, MAX_BYTES);
  const sha256 = createHash("sha256").update(buf).digest("hex");
  const type = res.headers.get("content-type") ?? "";
  const ext = type.includes("html") ? "html" : type.includes("pdf") ? "pdf" : "txt";
  const snapshot = `snapshots/${sha256.slice(0, 16)}.${ext}`;
  await mkdir(join(dir, "snapshots"), { recursive: true });
  await writeFile(join(dir, snapshot), buf);
  await log({
    url,
    final_url: res.url,
    fetched_at: fetchedAt,
    ok: res.ok,
    status: res.status,
    content_type: type,
    bytes: buf.length,
    sha256,
    snapshot,
    agent: process.env.SFF_AGENT_ID,
  });
  if (!res.ok) {
    console.error(`sff-fetch: HTTP ${res.status} for ${url}`);
    process.exit(1);
  }
  if (ext === "pdf") {
    console.log(`URL: ${url}\nFETCHED_AT: ${fetchedAt}\n[PDF saved to ${snapshot}; text extraction not supported — prefer an HTML source]`);
    process.exit(0);
  }
  const text = htmlToText(buf.toString("utf8"));
  console.log(`URL: ${url}\nFINAL_URL: ${res.url}\nFETCHED_AT: ${fetchedAt}\nSNAPSHOT: ${snapshot}\n---`);
  console.log(text.length > MAX_PRINT ? text.slice(0, MAX_PRINT) + `\n[... truncated, ${text.length} chars total]` : text);
} catch (e) {
  const msg = e?.cause?.code ?? e?.name ?? String(e);
  await log({ url, fetched_at: fetchedAt, ok: false, error: String(msg), agent: process.env.SFF_AGENT_ID });
  console.error(`sff-fetch: failed to fetch ${url}: ${msg}`);
  process.exit(1);
}
