/**
 * Per-fight "Balanced" weights: the planner (or `npm run reweigh`) decides how much each criterion counts for the
 * fight's focus ("host a 30-person company dinner" ≠ "best Mission burrito"). The orchestrator validates them and
 * writes them into the fight disk's rubric.json as presets.balanced; the app computes the winner from them.
 * Changing weights never needs a re-judge: scores are per criterion.
 */
import { readFile } from "node:fs/promises";
import { asset } from "../lib/assets.js";
import type { Disk } from "disk";
import { putJson } from "../lib/archil.js";
import { render } from "../agents/researcher.js";
import type { Rubric } from "../verdict/verdict.js";

export type BalancedPreset = { label: string; weights: Record<string, number>; why?: string; source?: "planner" | "reweigh" | "default"; focus?: string };

/** Standard weights from data/rubric.json — used for "Overall" fights and as the fallback. */
export async function defaultWeights(): Promise<Record<string, number>> {
  const base = JSON.parse(await readFile(asset("data/rubric.json"), "utf8")) as Rubric;
  return base.presets.balanced.weights;
}

/** The shared weighting rules (prompts/weights.rules.md), pre-rendered so they can be dropped into another prompt. */
export async function weightsRules(rubric: Rubric, category: string): Promise<string> {
  const d = await defaultWeights();
  return render(await readFile(asset("prompts/weights.rules.md"), "utf8"), {
    category,
    criteria_keys: rubric.criteria.map((c) => `\`${c.key}\``).join(", "),
    default_weights: rubric.criteria.map((c) => `${c.key} ${Math.round((d[c.key] ?? 0) * 100)}`).join(", "),
  });
}

/** Validate an agent's weights: known keys, numbers ≥ 0, positive total → normalized to sum 1 (rounded). */
export function normalizeWeights(raw: unknown, rubric: Rubric): Record<string, number> | null {
  if (!raw || typeof raw !== "object") return null;
  const keys = rubric.criteria.map((c) => c.key);
  const w = Object.fromEntries(keys.map((k) => [k, Number((raw as Record<string, unknown>)[k])]));
  if (keys.some((k) => !Number.isFinite(w[k]) || w[k] < 0)) return null;
  const total = keys.reduce((s, k) => s + w[k], 0);
  if (total <= 0) return null;
  return Object.fromEntries(keys.map((k) => [k, Math.round((w[k] / total) * 1000) / 1000]));
}

/** Write the fight's Balanced card into its rubric.json (keeps criteria; replaces presets with Balanced only). */
export async function applyBalanced(disk: Disk, rubric: Rubric, raw: unknown, why: unknown, source: "planner" | "reweigh", focus: string) {
  const w = normalizeWeights(raw, rubric);
  const balanced: BalancedPreset = w
    ? { label: "Balanced", weights: w, why: typeof why === "string" ? why.slice(0, 240) : undefined, source, focus }
    : { label: "Balanced", weights: await defaultWeights(), source: "default", focus };
  rubric.presets = { balanced } as Rubric["presets"];
  await putJson(disk, "rubric.json", rubric);
  return balanced;
}
