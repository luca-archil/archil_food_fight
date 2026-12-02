/**
 * Re-set a fight's Balanced weights for its focus (fights from before per-fight weights, or after editing the
 * rules). Runs only the weights step in a locked-down sandbox (no web; a few cents), then writes rubric.json.
 * Scores are untouched, so there's no re-judge: the site recomputes the winner.
 *   npm run reweigh -- --disk dsk-… [--firewall --broker]
 */
import { parseArgs } from "node:util";
import { archil, getJson, REGION } from "../src/lib/archil.js";
import { EventLog } from "../src/lib/events.js";
import { createAgentSandbox, destroySandbox } from "../src/agents/sandbox.js";
import { runAgent } from "../src/agents/runner.js";
import { stamp, type Matchup } from "../src/matchup/plan.js";
import { applyBalanced, weightsRules } from "../src/matchup/weights.js";
import type { Rubric } from "../src/verdict/verdict.js";

const { values: a } = parseArgs({
  options: { disk: { type: "string" }, firewall: { type: "boolean", default: false }, broker: { type: "boolean", default: false }, model: { type: "string", default: "sonnet" } },
});
if (!a.disk) throw new Error("--disk required");
const disk = await archil().disks.get(a.disk);
const m = (await getJson<Matchup>(disk, "matchup.json"))!;
const rubric = (await getJson<Rubric>(disk, "rubric.json"))!;
const runId = `rw-${stamp()}`;
const events = new EventLog(disk, runId);
console.log(`${m.restaurant_a} vs ${m.restaurant_b} — focus: ${m.category} (${disk.id}, ${REGION})`);
const sb = await createAgentSandbox({ disk, agentId: "weights", runId, useTemplate: true, firewall: a.firewall, egress: "lockdown", brokerAnthropicKey: a.broker });
try {
  const r = await runAgent({
    sb, disk, events, agentId: "weights", role: "planner",
    systemPrompt: "weights.system", userPrompt: "weights.user",
    vars: { restaurant_a: m.restaurant_a, restaurant_b: m.restaurant_b, category: m.category, weights_rules: await weightsRules(rubric, m.category) },
    locks: ["weights.json"], outputs: ["weights.json"], tools: "Read,Write",
    model: a.model!, budgetUsd: 0.2, timeoutS: 120, brokerAnthropicKey: a.broker, transcriptKey: "log/agents/weights.jsonl",
  });
  if (r.outcome !== "ok") throw new Error(`weights agent ${r.outcome}`);
  const w = (await getJson<{ weights?: unknown; weights_why?: string }>(disk, "weights.json"))!;
  const b = await applyBalanced(disk, rubric, w.weights, w.weights_why, "reweigh", m.category);
  await events.flush();
  console.log(`balanced (${b.source}): ${Object.entries(b.weights).map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join(", ")}`);
  console.log(`  why: ${b.why ?? "—"}\n  agent cost $${r.usage.cost_usd?.toFixed(3)}`);
} finally {
  await destroySandbox(sb);
}
