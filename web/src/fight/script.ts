/**
 * Turns a verdict into a fight script: one exchange per contested criterion (the higher score lands the punch, a tie
 * is a traded swing), then a knockout for the overall loser. The winner is computed by the app, never by the judge,
 * with the same rule as src/verdict/verdict.ts `decide()`: preset weights renormalized to the contested criteria.
 */
export type Side = "a" | "b";
export type Clip = "idle" | "punch" | "hit" | "knockout" | "victory";

export type SampleVerdict = {
  a: string;
  b: string;
  criteria: Record<string, string>;
  verdict: {
    contested: string[];
    scores: Record<string, { a: number; b: number; ref_call: string; best_punch?: Partial<Record<Side, Line & { id: string }>> }>;
    ref_closing: string;
  };
  weights: Record<string, number>;
};

/** What a fighter says before throwing: the judge's pick of that side's best claim for the round. */
export type Line = { jab: string; source: string };

export type Exchange = {
  round: number;
  key: string;
  name: string;
  /** label that fits a phone scorecard cell */
  short: string;
  a: number;
  b: number;
  /** who lands the punch; null = even round, both swing, nobody is rocked */
  attacker: Side | null;
  refCall: string;
  /** spoken in order: the round's loser first, then the winner answers and lands the punch (tie: red first) */
  lines: { side: Side; line: Line }[];
};

export type FightScript = {
  names: Record<Side, string>;
  exchanges: Exchange[];
  decision: { a: number; b: number; winner: Side | "draw" };
  refClosing: string;
};

const SHORT: Record<string, string> = { authenticity: "Auth", quality: "Food", value: "Value", experience: "Vibe", consistency: "Rely", convenience: "Access" };

export function buildScript(v: SampleVerdict, weightsOverride?: Record<string, number>): FightScript {
  const weights = weightsOverride ?? v.weights;
  const keys = v.verdict.contested.filter((k) => v.verdict.scores[k]);
  const exchanges = keys.map((key, i): Exchange => {
    const s = v.verdict.scores[key];
    const name = v.criteria[key] ?? key;
    const attacker: Side | null = s.a === s.b ? null : s.a > s.b ? "a" : "b";
    const order: Side[] = attacker === "a" ? ["b", "a"] : ["a", "b"];
    const lines = order.flatMap((side) => (s.best_punch?.[side] ? [{ side, line: { jab: s.best_punch[side]!.jab, source: s.best_punch[side]!.source } }] : []));
    return { round: i + 1, key, name, short: SHORT[key] ?? name.split(" ").pop()!, a: s.a, b: s.b, attacker, refCall: s.ref_call, lines };
  });
  const total = keys.reduce((t, k) => t + (weights[k] ?? 0), 0);
  const w = (k: string) => (total > 0 ? (weights[k] ?? 0) / total : 1 / keys.length);
  const a = keys.reduce((t, k) => t + v.verdict.scores[k].a * w(k), 0);
  const b = keys.reduce((t, k) => t + v.verdict.scores[k].b * w(k), 0);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    names: { a: v.a, b: v.b },
    exchanges,
    decision: { a: r2(a), b: r2(b), winner: Math.abs(a - b) < 0.05 ? "draw" : a > b ? "a" : "b" },
    refClosing: v.verdict.ref_closing,
  };
}

/** Time to read a line out loud-ish: ~55 ms per character plus a beat, clamped to 2.6–6.5 s. */
export const readSeconds = (text: string) => Math.min(6.5, Math.max(2.6, 0.9 + text.length * 0.055));
