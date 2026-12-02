/** Shapes the site's API returns. Built server-side from the matchup disk; safe to send to the browser. */

export type Side = "a" | "b";

export type Criterion = { key: string; name: string; description?: string };
/** `why`/`source`/`focus`: set when the fight's planner weighted Balanced for its focus (see src/matchup/weights.ts). */
export type Preset = { label: string; weights: Record<string, number>; why?: string; source?: "planner" | "reweigh" | "default"; focus?: string };

/** A validated claim. Only the short quote + URL leave the server (spec §13: no full snapshots on public pages). */
export type Claim = {
  id: string;
  side: Side;
  criterion: string;
  stance?: string;
  jab?: string;
  claim: string;
  quote: string;
  url: string;
  source: string;
  source_date: string | null;
};

export type Score = {
  a: number;
  b: number;
  why: string;
  ref_call?: string;
  evidence: string[];
  best_punch?: Partial<Record<Side, string>>;
};

export type Verdict = {
  judged_at: string;
  contested: string[];
  scores: Record<string, Score>;
  flags: { claim_id: string; side: Side; issue: string; deduction: number; note: string }[];
  judges_take: string;
  ref_closing?: string;
  sources_checked?: number;
};

export type MatchupEvent = { ts: string; agent: string; role?: string; type: string; [k: string]: unknown };

export type MatchupStatus = "queued" | "planning" | "researching" | "arguing" | "judging" | "judged" | "failed";

export type MatchupSummary = {
  disk: string;
  id: string;
  a: string;
  b: string;
  category: string;
  created_at: string;
  status: MatchupStatus;
  featured?: boolean;
  /** winner under the balanced preset, when judged */
  winner?: Side | "draw";
  score?: { a: number; b: number };
};

export type MatchupView = MatchupSummary & {
  criteria: Criterion[];
  presets: Record<string, Preset>;
  verdict: Verdict | null;
  claims: Claim[];
  events: MatchupEvent[];
  /** disk keys (no snapshots, no agent transcripts) for the live tree */
  files: { key: string; size: number }[];
  tasks: { id: string; side: Side; criterion: string; question: string }[];
  /** the latest run on this disk has logged run_finished (a verdict can exist a few seconds before that) */
  finished: boolean;
  fetched_at: string;
};
