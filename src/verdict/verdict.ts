import type { Disk } from "disk";
import { getJson, getText } from "../lib/archil.js";
import type { Claim, FetchLogEntry, ValidationResult } from "../research/validate.js";

/** One claim as the judge (and the UI) see it. `id` is stable for the life of the matchup: `<task>-c<n>`. */
export type JudgeClaim = Claim & {
  id: string;
  side: "a" | "b";
  task: string;
  agent: string;
  validation: "valid" | "rejected";
  rejection?: string;
  snapshot: string | null;
};

export type JudgeInput = {
  matchup: { id: string; category: string; restaurant_a: string; restaurant_b: string };
  criteria: { key: string; name: string; measures: string }[];
  contested: string[];
  claims: JudgeClaim[];
  built_at: string;
};

export type Verdict = {
  matchup_id: string;
  judged_at: string;
  contested: string[];
  scores: Record<
    string,
    {
      a: number;
      b: number;
      why: string;
      evidence: string[];
      best_punch: { a: string | null; b: string | null };
      ref_call: string;
    }
  >;
  flags: { claim_id: string; side: "a" | "b"; criterion: string; issue: string; deduction: number; note: string }[];
  spot_checks?: { claim_id: string; snapshot: string; result: string; note?: string }[];
  judges_take: string;
  ref_closing: string;
  sources_checked: number;
};

export type Rubric = {
  criteria: { key: string; name: string; measures: string }[];
  presets: Record<string, { label: string; weights: Record<string, number> }>;
};

function parseJsonl<T>(s: string): T[] {
  return s.split("\n").flatMap((l) => {
    try {
      return l.trim() ? [JSON.parse(l) as T] : [];
    } catch {
      return [];
    }
  });
}

/**
 * Compile every claim on the disk (from the orchestrator's validation files) into one registry with stable ids and
 * snapshot paths. Written to /claims/index.json; side leads and the judge read it, and the UI uses it to resolve claim ids.
 */
export async function buildJudgeInput(disk: Disk): Promise<JudgeInput> {
  const matchup = (await getJson<JudgeInput["matchup"]>(disk, "matchup.json"))!;
  const rubric = (await getJson<Rubric>(disk, "rubric.json"))!;
  const keys = (await disk.listObjects("log/validation/", { recursive: true })).objects
    .map((o) => o.key)
    .filter((k) => k.endsWith(".json"))
    .sort();

  const claims: JudgeClaim[] = [];
  for (const key of keys) {
    const v = (await getJson<ValidationResult>(disk, key))!;
    const dir = `evidence/${v.side}/${v.agent}`;
    const log = parseJsonl<FetchLogEntry>((await getText(disk, `${dir}/fetch-log.jsonl`)) ?? "");
    const snap = (url: string) => {
      const e = log.find((x) => x.ok && x.snapshot && (x.url === url || x.final_url === url));
      return e ? `${dir}/${e.snapshot}` : null;
    };
    let n = 0;
    const base = { side: v.side as "a" | "b", task: v.task_id, agent: v.agent };
    for (const c of v.valid) claims.push({ ...c, ...base, id: `${v.task_id}-c${++n}`, validation: "valid", snapshot: snap(c.url) });
    for (const r of v.rejected) {
      if (!r.claim?.claim) continue;
      claims.push({ ...r.claim, ...base, id: `${v.task_id}-c${++n}`, validation: "rejected", rejection: `${r.reason}: ${r.detail}`, snapshot: snap(r.claim.url) });
    }
  }
  const contested = rubric.criteria.map((c) => c.key).filter((k) => claims.some((c) => c.validation === "valid" && c.criterion === k));
  return {
    matchup,
    criteria: rubric.criteria.map(({ key, name, measures }) => ({ key, name, measures })),
    contested,
    claims,
    built_at: new Date().toISOString(),
  };
}

/** Structural checks on the judge's output. Returns human-readable problems (empty = OK). */
export function checkVerdict(v: Verdict, input: JudgeInput): string[] {
  const errs: string[] = [];
  const ids = new Map(input.claims.map((c) => [c.id, c]));
  const want = new Set(input.contested);
  for (const k of Object.keys(v.scores ?? {})) if (!want.has(k)) errs.push(`scores has uncontested criterion ${k}`);
  for (const k of want) {
    const s = v.scores?.[k];
    if (!s) {
      errs.push(`missing score for ${k}`);
      continue;
    }
    for (const side of ["a", "b"] as const) {
      if (!Number.isInteger(s[side]) || s[side] < 0 || s[side] > 10) errs.push(`${k}.${side} must be an integer 0–10 (got ${s[side]})`);
      const bp = s.best_punch?.[side];
      if (bp && !ids.has(bp)) errs.push(`${k}.best_punch.${side} unknown claim ${bp}`);
    }
    for (const id of s.evidence ?? []) if (!ids.has(id)) errs.push(`${k}.evidence unknown claim ${id}`);
    if (!s.ref_call) errs.push(`${k}.ref_call missing`);
  }
  for (const f of v.flags ?? []) if (!ids.has(f.claim_id)) errs.push(`flag on unknown claim ${f.claim_id}`);
  if (!v.ref_closing) errs.push("ref_closing missing");
  return errs;
}

export type Decision = { a: number; b: number; winner: "a" | "b" | "draw"; margin: number };

/**
 * The winner is computed here, never by the judge (spec §6): Σ score × weight over the contested criteria, with the
 * preset's weights renormalized to those criteria. Returns 0–10 totals.
 */
export function decide(v: Verdict, weights: Record<string, number>): Decision {
  const keys = v.contested.filter((k) => v.scores[k]);
  const total = keys.reduce((s, k) => s + (weights[k] ?? 0), 0);
  // Preset weights renormalized to the contested criteria; equal weights if the preset weights none of them.
  const w = (k: string) => (total > 0 ? (weights[k] ?? 0) / total : 1 / keys.length);
  const a = keys.reduce((s, k) => s + v.scores[k].a * w(k), 0);
  const b = keys.reduce((s, k) => s + v.scores[k].b * w(k), 0);
  const margin = Math.abs(a - b);
  return { a: round(a), b: round(b), margin: round(margin), winner: margin < 0.05 ? "draw" : a > b ? "a" : "b" };
}
const round = (x: number) => Math.round(x * 100) / 100;

export function decideAllPresets(v: Verdict, rubric: Rubric) {
  return Object.fromEntries(Object.entries(rubric.presets).map(([k, p]) => [k, { label: p.label, ...decide(v, p.weights) }]));
}
