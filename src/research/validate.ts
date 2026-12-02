import type { Disk } from "disk";
// Same extractor the agent's sff-fetch used, so quotes are checked against exactly the text the agent saw.
import { htmlToText, normalizeForMatch } from "../../sandbox/bin/extract.mjs";
import { getJson, getText, putJson } from "../lib/archil.js";

export type Claim = {
  claim: string;
  /** ≤12-word line for the fight replay; must be supported by the quote. */
  jab?: string;
  quote: string;
  url: string;
  fetched_at?: string;
  criterion: string;
  stance?: "for" | "against";
  confidence?: "high" | "medium" | "low";
  source_date?: string | null;
};

export type ClaimsFile = {
  task_id: string;
  side: string;
  restaurant: string;
  question: string;
  criterion: string;
  claims: Claim[];
  summary: string;
};

export type FetchLogEntry = {
  url: string;
  final_url?: string;
  fetched_at: string;
  ok: boolean;
  status?: number;
  content_type?: string;
  sha256?: string;
  snapshot?: string;
  error?: string;
  agent?: string;
};

export type Rejection = { claim: Claim; reason: "uncited" | "unverifiable" | "malformed"; detail: string };

export type ValidationResult = {
  task_id: string;
  side: string;
  agent: string;
  validated_at: string;
  claims_file: string | null;
  total: number;
  valid: Claim[];
  rejected: Rejection[];
  fetches: { attempted: number; ok: number; refused: number; failed: number };
};

export type SourceIndexEntry = {
  url: string;
  final_url?: string;
  fetched_at: string;
  sha256: string;
  snapshot: string; // disk path; private (spec §13: never served on public share pages)
  agent: string;
  cited_by: string[]; // task ids
};

const MIN_QUOTE = 12;

/**
 * Check every claim an agent wrote for one task:
 *  - its URL must be in the agent's fetch log with a successful fetch from this run (else "uncited"),
 *  - its quote must appear verbatim (modulo case/whitespace/curly quotes) in the saved snapshot (else "unverifiable").
 * A quote with "..." is accepted if each piece appears in order.
 */
export async function validateTask(disk: Disk, side: string, agent: string, taskId: string): Promise<ValidationResult> {
  const dir = `evidence/${side}/${agent}`;
  const claimsKey = `${dir}/${taskId}.claims.json`;
  const result: ValidationResult = {
    task_id: taskId,
    side,
    agent,
    validated_at: new Date().toISOString(),
    claims_file: null,
    total: 0,
    valid: [],
    rejected: [],
    fetches: { attempted: 0, ok: 0, refused: 0, failed: 0 },
  };

  const log = parseJsonl<FetchLogEntry>((await getText(disk, `${dir}/fetch-log.jsonl`)) ?? "");
  result.fetches.attempted = log.length;
  result.fetches.ok = log.filter((e) => e.ok).length;
  result.fetches.refused = log.filter((e) => e.error?.startsWith("blocked") || e.error?.startsWith("robots")).length;
  result.fetches.failed = result.fetches.attempted - result.fetches.ok - result.fetches.refused;

  let file: ClaimsFile | null = null;
  try {
    file = await getJson<ClaimsFile>(disk, claimsKey);
  } catch (e) {
    result.rejected.push({ claim: {} as Claim, reason: "malformed", detail: `claims file is not valid JSON: ${e}` });
    return result;
  }
  if (!file) return result;
  result.claims_file = claimsKey;
  const claims = Array.isArray(file.claims) ? file.claims : [];
  result.total = claims.length;

  const textCache = new Map<string, string>();
  const snapshotText = async (entry: FetchLogEntry) => {
    const key = `${dir}/${entry.snapshot}`;
    if (!textCache.has(key)) {
      const raw = (await getText(disk, key)) ?? "";
      textCache.set(key, normalizeForMatch(entry.content_type?.includes("html") ? htmlToText(raw) : raw));
    }
    return textCache.get(key)!;
  };

  for (const c of claims) {
    if (!c || typeof c.claim !== "string" || typeof c.quote !== "string" || typeof c.url !== "string") {
      result.rejected.push({ claim: c, reason: "malformed", detail: "missing claim, quote or url" });
      continue;
    }
    const fetched = log.find((e) => e.ok && e.snapshot && (e.url === c.url || e.final_url === c.url));
    if (!fetched) {
      const attempt = log.find((e) => e.url === c.url);
      result.rejected.push({
        claim: c,
        reason: "uncited",
        detail: attempt ? `fetch of this URL failed (${attempt.error ?? `HTTP ${attempt.status}`})` : "URL was never fetched with sff-fetch in this run",
      });
      continue;
    }
    const q = normalizeForMatch(c.quote);
    if (q.replace(/\.\.\./g, "").length < MIN_QUOTE) {
      result.rejected.push({ claim: c, reason: "unverifiable", detail: "quote too short to verify" });
      continue;
    }
    const text = await snapshotText(fetched);
    if (!containsInOrder(text, q.split("...").map((s: string) => s.trim()).filter(Boolean))) {
      result.rejected.push({ claim: c, reason: "unverifiable", detail: "quote not found on the fetched page" });
      continue;
    }
    result.valid.push(c);
  }
  return result;
}

function containsInOrder(text: string, pieces: string[]): boolean {
  let from = 0;
  for (const p of pieces) {
    const i = text.indexOf(p, from);
    if (i < 0) return false;
    from = i + p.length;
  }
  return pieces.length > 0;
}

function parseJsonl<T>(s: string): T[] {
  return s
    .split("\n")
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as T];
      } catch {
        return [];
      }
    });
}

/**
 * Merge an agent's successful fetches into /sources/index.json (spec §4). The orchestrator is the only writer of
 * this file, so read-modify-write is safe.
 */
export async function mergeSourceIndex(disk: Disk, v: ValidationResult) {
  const dir = `evidence/${v.side}/${v.agent}`;
  const log = parseJsonl<FetchLogEntry>((await getText(disk, `${dir}/fetch-log.jsonl`)) ?? "");
  const index = (await getJson<{ sources: SourceIndexEntry[] }>(disk, "sources/index.json")) ?? { sources: [] };
  const cited = new Set(v.valid.map((c) => c.url));
  for (const e of log.filter((x) => x.ok && x.sha256 && x.snapshot)) {
    const snapshot = `${dir}/${e.snapshot}`;
    let entry = index.sources.find((s) => s.sha256 === e.sha256 && s.url === e.url);
    if (!entry) {
      entry = { url: e.url, final_url: e.final_url, fetched_at: e.fetched_at, sha256: e.sha256!, snapshot, agent: v.agent, cited_by: [] };
      index.sources.push(entry);
    }
    if ((cited.has(e.url) || (e.final_url && cited.has(e.final_url))) && !entry.cited_by.includes(v.task_id)) {
      entry.cited_by.push(v.task_id);
    }
  }
  await putJson(disk, "sources/index.json", index);
  await putJson(disk, `log/validation/${v.task_id}.json`, v);
}
