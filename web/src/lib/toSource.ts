/** MatchupView (from the disk) → the input the 3D fight plays. Pure; runs on server or client. */
import type { SampleVerdict } from "@/fight/script";
import type { MatchupView, Side } from "./types";

export function toFightSource(v: MatchupView, weights?: Record<string, number>): SampleVerdict | null {
  if (!v.verdict) return null;
  const byId = new Map(v.claims.map((c) => [c.id, c]));
  const names = Object.fromEntries(v.criteria.map((c) => [c.key, c.name]));
  const scores: SampleVerdict["verdict"]["scores"] = {};
  for (const k of v.verdict.contested) {
    const s = v.verdict.scores[k];
    if (!s) continue;
    const pick = (side: Side) => {
      // the judge's best punch; otherwise the first cited claim for that side in this round
      const c = byId.get(s.best_punch?.[side] ?? "") ?? s.evidence.map((id) => byId.get(id)).find((x) => x?.side === side);
      return c ? { id: c.id, jab: c.jab || c.claim, source: c.source } : undefined;
    };
    const a = pick("a"), b = pick("b");
    scores[k] = { a: s.a, b: s.b, ref_call: s.ref_call ?? `${names[k] ?? k}: ${s.a} to ${s.b}.`, best_punch: { ...(a && { a }), ...(b && { b }) } };
  }
  return {
    a: v.a,
    b: v.b,
    criteria: names,
    verdict: { contested: Object.keys(scores), scores, ref_closing: v.verdict.ref_closing ?? "" },
    weights: weights ?? (v.presets.balanced ?? Object.values(v.presets)[0])?.weights ?? {},
  };
}

export const sideName = (v: Pick<MatchupView, "a" | "b">, s: Side | "draw") => (s === "draw" ? "Draw" : v[s]);
