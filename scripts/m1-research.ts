/**
 * M1 — one researcher, one task (spec §11).
 *
 * Creates a matchup disk (or reuses one), writes matchup/rubric/task files through the S3 API, starts one agent
 * sandbox with the disk mounted in conditional mode, runs the research task (claim → lock → Claude Code → sync →
 * checkin), then validates every citation against the agent's fetch log + page snapshots and merges
 * /sources/index.json.
 *
 *   npm run m1 -- --restaurant "La Taqueria" --opponent "El Farolito" --category "Mission burrito" \
 *                 --criterion authenticity --question "How regionally specific is the menu?"
 *
 * Flags: --side a|b  --model sonnet  --budget 0.75  --timeout 360  --max-fetches 8
 *        --no-template (install Claude Code per sandbox instead of forking the template)
 *        --firewall (paid plans: deny review sites at the network level)  --broker (paid: keep Anthropic key out)
 *        --dry [--dry-url URL] (no LLM: canned agent, tests the plumbing)  --disk dsk-… (reuse)  --keep  --delete-disk
 */
import { parseArgs } from "node:util";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { Disk, Sandbox } from "disk";
import { archil, getJson, ms, putJson, REGION } from "../src/lib/archil.js";
import { EventLog } from "../src/lib/events.js";
import { checkEgress, createAgentSandbox, destroySandbox } from "../src/agents/sandbox.js";
import { runResearcher, type ResearchTask } from "../src/agents/researcher.js";
import { mergeSourceIndex, validateTask } from "../src/research/validate.js";

const { values: a } = parseArgs({
  options: {
    restaurant: { type: "string" },
    opponent: { type: "string", default: "TBD" },
    category: { type: "string" },
    side: { type: "string", default: "a" },
    criterion: { type: "string", default: "authenticity" },
    question: { type: "string" },
    model: { type: "string", default: "sonnet" },
    budget: { type: "string", default: "0.75" },
    timeout: { type: "string", default: "360" },
    "max-fetches": { type: "string", default: "8" },
    "no-template": { type: "boolean", default: false },
    firewall: { type: "boolean", default: false },
    broker: { type: "boolean", default: false },
    dry: { type: "boolean", default: false },
    "dry-url": { type: "string", default: "https://pypi.org/project/requests/" },
    disk: { type: "string" },
    task: { type: "string" },
    agent: { type: "string" },
    keep: { type: "boolean", default: false },
    "delete-disk": { type: "boolean", default: false },
  },
});

if (!a.dry && (!a.restaurant || !a.category)) {
  console.error('usage: npm run m1 -- --restaurant "…" --category "…" [--opponent "…"] [--criterion …] [--question "…"]  (or --dry)');
  process.exit(2);
}
const side = a.side === "b" ? "b" : "a";
const restaurant = a.restaurant ?? "Dry Run Diner";
const category = a.category ?? "Dry run";
const rubric = JSON.parse(await readFile("data/rubric.json", "utf8")) as {
  criteria: { key: string; measures: string }[];
};
const crit = rubric.criteria.find((c) => c.key === a.criterion);
if (!crit) {
  console.error(`unknown criterion ${a.criterion}; one of ${rubric.criteria.map((c) => c.key).join(", ")}`);
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-").toLowerCase();
const runId = `m1-${stamp}-${a.task ?? (a.side === "b" ? "b-001" : "a-001")}`;
const agentId = a.agent ?? `${side}-r1`;
const task: ResearchTask = {
  taskId: a.task ?? `${side}-001`,
  side,
  criterion: crit.key,
  criterionDescription: crit.measures,
  question: a.question ?? defaultQuestion(crit.key, restaurant),
};
const matchup = side === "a"
  ? { restaurantA: restaurant, restaurantB: a.opponent!, category }
  : { restaurantA: a.opponent!, restaurantB: restaurant, category };

function defaultQuestion(criterion: string, r: string): string {
  const q: Record<string, string> = {
    authenticity: `How true to the cuisine's roots is ${r}'s food: regional specificity of the menu, traditional technique, house-made components?`,
    quality: `What do critics and public discussions consistently say about the quality of ${r}'s signature dishes?`,
    value: `What does ${r}'s signature item cost, and what do sources say about portion size?`,
    experience: `What is the atmosphere, service and typical wait like at ${r}?`,
    consistency: `Has coverage of ${r} changed over time — any "gone downhill" or "better than ever" mentions?`,
    convenience: `What are ${r}'s hours (especially late night), location and transit access, and how long are the lines?`,
  };
  return q[criterion];
}

const timings: Record<string, number> = {};
let disk: Disk | undefined;
let sb: Sandbox | undefined;
let exitCode = 0;

try {
  console.log(`M1 ${a.dry ? "(dry) " : ""}— ${restaurant} (side ${side.toUpperCase()}), ${task.taskId}: ${task.question}\n`);

  // 1. Matchup disk + immutable inputs (spec §4), written through the S3 API — no mount needed.
  if (a.disk) {
    disk = await archil().disks.get(a.disk);
  } else {
    const [created, createMs] = await ms(() => archil().disks.create({ name: `sff-${runId}` }));
    disk = created.disk;
    timings.disk_create_ms = createMs;
  }
  console.log(`  disk ${disk.id} (${REGION})`);
  const events = new EventLog(disk, runId);

  if (!(await getJson(disk, "matchup.json"))) {
    await putJson(disk, "matchup.json", {
      id: runId,
      category,
      restaurant_a: matchup.restaurantA,
      restaurant_b: matchup.restaurantB,
      created_by: "cli:m1",
      created_at: new Date().toISOString(),
    });
    await putJson(disk, "rubric.json", rubric);
  }
  await putJson(disk, `tasks/${task.taskId}.json`, {
    id: task.taskId,
    side,
    question: task.question,
    criterion: task.criterion,
    created_at: new Date().toISOString(),
  });
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "run_started", milestone: "M1", disk_id: disk.id });

  // 2. Agent sandbox: template fork (Claude Code preinstalled) + conditional mount of the matchup disk.
  const [created, sbMs] = await ms(() =>
    createAgentSandbox({
      disk: disk!,
      agentId,
      runId,
      useTemplate: !a["no-template"],
      firewall: a.firewall,
      brokerAnthropicKey: a.broker,
      timings,
    }),
  );
  sb = created;
  timings.sandbox_ready_ms = sbMs;
  await events.emit({ agent: agentId, role: "researcher", type: "sandbox_ready", sandbox: sb.name, ...timings });
  if (a.firewall || a.broker) {
    const egress = await checkEgress(sb, { firewall: a.firewall, brokerAnthropicKey: a.broker });
    console.log(`  egress check: ${egress.raw}`);
    await events.emit({ agent: agentId, role: "researcher", type: "sandbox_ready", egress_check: egress });
    if (egress.yelp_blocked === false || egress.anthropic_via_broker === false) {
      throw new Error(`egress policy not in effect: ${JSON.stringify(egress)}`);
    }
  }

  // 3. Research.
  const [res, runMs] = await ms(() =>
    runResearcher({
      sb: sb!,
      disk: disk!,
      events,
      agentId,
      task,
      matchup,
      model: a.model!,
      budgetUsd: Number(a.budget),
      timeoutS: Number(a.timeout),
      maxFetches: Number(a["max-fetches"]),
      brokerAnthropicKey: a.broker,
      dry: a.dry ? { url: a["dry-url"]! } : undefined,
    }),
  );
  timings.research_ms = runMs;

  // 4. Validate citations against the fetch log and snapshots; merge the source index.
  const v = await validateTask(disk, side, agentId, task.taskId);
  await mergeSourceIndex(disk, v);
  await events.emit({
    agent: "orchestrator",
    role: "orchestrator",
    type: "validated",
    task: task.taskId,
    valid: v.valid.length,
    rejected: v.rejected.length,
    fetches: v.fetches,
  });
  await events.emit({
    agent: "orchestrator",
    role: "orchestrator",
    type: "run_finished",
    outcome: res.outcome,
    cost_usd: res.usage.cost_usd,
    research_ms: runMs,
  });
  await events.flush();

  // 5. Report.
  console.log(`\nOutcome: ${res.outcome} (exit ${res.exitCode})`);
  console.log(`Fetches: ${v.fetches.ok} ok, ${v.fetches.refused} refused, ${v.fetches.failed} failed (of ${v.fetches.attempted})`);
  console.log(`Claims: ${v.valid.length} valid / ${v.total} total`);
  for (const c of v.valid) console.log(`  ✓ [${c.stance ?? "for"}] ${c.claim}\n      "${c.quote}"\n      ${c.url}`);
  for (const r of v.rejected) console.log(`  ✗ (${r.reason}) ${r.claim?.claim ?? "?"} — ${r.detail}`);
  if (res.usage.cost_usd !== undefined) {
    console.log(`LLM: $${res.usage.cost_usd.toFixed(4)}, ${res.usage.num_turns} turns, ${res.usage.output_tokens} output tokens, ${res.usage.web_search_requests ?? 0} searches`);
  }
  console.log(`Archil op timings (in-guest): ${JSON.stringify(res.archilMs)}`);
  console.log(`Orchestrator timings: ${JSON.stringify(timings)}`);

  await mkdir("results", { recursive: true });
  const out = `results/${runId}.json`;
  await writeFile(out, JSON.stringify({ runId, diskId: disk.id, region: REGION, task, matchup, result: res, validation: v, timings }, null, 2));
  console.log(`\nResults: ${out}   Disk: ${disk.id} (evidence/${side}/${agentId}/, log/events.jsonl, sources/index.json)`);
  if (res.outcome !== "done") exitCode = 1;
} catch (e) {
  console.error(`\nM1 failed: ${e instanceof Error ? e.stack : e}`);
  exitCode = 1;
} finally {
  if (sb && !a.keep) await destroySandbox(sb);
  else if (sb) console.log(`--keep: sandbox ${sb.name} left running`);
  if (disk && a["delete-disk"] && !a.disk) {
    await disk.delete();
    console.log(`deleted disk ${disk.id}`);
  }
}
process.exit(exitCode);
