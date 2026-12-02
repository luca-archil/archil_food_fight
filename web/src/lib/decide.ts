/**
 * Preset decision — the same rule as the CLI's src/verdict/verdict.ts `decide()`: preset weights renormalized to the
 * contested criteria. The judge never names a winner; the app computes it, so re-weighting is free and instant.
 */
import type { Preset, Side, Verdict } from "./types";

export type Decision = { a: number; b: number; margin: number; winner: Side | "draw" };

export function decide(v: Pick<Verdict, "contested" | "scores">, weights: Record<string, number>): Decision {
  const keys = v.contested.filter((k) => v.scores[k]);
  const total = keys.reduce((s, k) => s + (weights[k] ?? 0), 0);
  const w = (k: string) => (total > 0 ? (weights[k] ?? 0) / total : 1 / keys.length);
  const a = keys.reduce((s, k) => s + v.scores[k].a * w(k), 0);
  const b = keys.reduce((s, k) => s + v.scores[k].b * w(k), 0);
  const r = (x: number) => Math.round(x * 100) / 100;
  const margin = Math.abs(a - b);
  return { a: r(a), b: r(b), margin: r(margin), winner: margin < 0.05 ? "draw" : a > b ? "a" : "b" };
}

export function decideAll(v: Pick<Verdict, "contested" | "scores">, presets: Record<string, Preset>) {
  return Object.fromEntries(Object.entries(presets).map(([k, p]) => [k, { label: p.label, ...decide(v, p.weights) }]));
}

/** Share of the final card each contested criterion carries under `weights` (for "this round counted 31%"). */
export function weightShares(contested: string[], weights: Record<string, number>) {
  const total = contested.reduce((s, k) => s + (weights[k] ?? 0), 0);
  return Object.fromEntries(contested.map((k) => [k, total > 0 ? (weights[k] ?? 0) / total : 1 / contested.length]));
}

/**
 * Whole-number percentages that always add up to exactly 100 (largest-remainder rounding). Rounding each share on
 * its own can give 99 or 101 (e.g. three equal shares → 33 + 33 + 33).
 */
export function percentShares(contested: string[], weights: Record<string, number>): Record<string, number> {
  const share = weightShares(contested, weights);
  const raw = contested.map((k) => ({ k, v: share[k] * 100 }));
  const out = Object.fromEntries(raw.map(({ k, v }) => [k, Math.floor(v)]));
  let left = 100 - raw.reduce((s, { k }) => s + out[k], 0);
  for (const { k } of [...raw].sort((x, y) => (y.v - Math.floor(y.v)) - (x.v - Math.floor(x.v)))) {
    if (left <= 0) break;
    out[k] += 1;
    left -= 1;
  }
  return out;
}
