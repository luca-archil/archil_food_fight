/**
 * Judge a matchup disk on its own (also run as the last stage of `npm run matchup`): compile /claims/index.json from
 * the validated claims, run the judge in a locked-down sandbox (no web; Anthropic API only), check /verdict.json,
 * checkpoint the disk as `verdict`, and print the decision under every preset.
 *
 *   npm run judge -- --disk dsk-… [--model sonnet] [--budget 1.5] [--timeout 420] [--firewall --broker] [--keep]
 */
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { archil, REGION } from "../src/lib/archil.js";
import { EventLog } from "../src/lib/events.js";
import { judgeStep, printVerdict } from "../src/matchup/steps.js";
import { stamp } from "../src/matchup/plan.js";

const { values: a } = parseArgs({
  options: {
    disk: { type: "string" },
    model: { type: "string", default: "sonnet" },
    budget: { type: "string", default: "1.50" },
    timeout: { type: "string", default: "420" },
    "spot-checks": { type: "string", default: "3" },
    firewall: { type: "boolean", default: false },
    broker: { type: "boolean", default: false },
    "no-checkpoint": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
  },
});
if (!a.disk) {
  console.error("usage: npm run judge -- --disk dsk-… [--firewall --broker]");
  process.exit(2);
}

const runId = `judge-${stamp()}`;
try {
  const disk = await archil().disks.get(a.disk);
  const events = new EventLog(disk, runId);
  const r = await judgeStep({
    disk,
    events,
    runId,
    model: a.model!,
    budgetUsd: Number(a.budget),
    timeoutS: Number(a.timeout),
    spotChecks: Number(a["spot-checks"]),
    firewall: a.firewall,
    broker: a.broker,
    noCheckpoint: a["no-checkpoint"],
    keep: a.keep,
  });
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "run_finished", stage: "judge", cost_usd: r.result.usage.cost_usd });
  await events.flush();
  printVerdict(r);
  await mkdir("results", { recursive: true });
  await writeFile(`results/${runId}.json`, JSON.stringify({ runId, diskId: disk.id, region: REGION, ...r, input: undefined }, null, 2));
  console.log(`\nResults: results/${runId}.json   Disk: ${disk.id} (verdict.json, claims/index.json)`);
  process.exit(r.problems.length ? 1 : 0);
} catch (e) {
  console.error(`\nJudge failed: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
