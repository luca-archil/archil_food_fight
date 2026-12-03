/**
 * A full matchup (spec §11): planner → research (N researchers per side racing for tasks) → cases → rebuttals → judge,
 * with an Archil checkpoint after `planned`, `research_done`, `rebuttals_done` and `verdict`.
 *
 * Called by the CLI (`scripts/matchup.ts`) and by the site, which runs it inside the request that started the fight
 * (serverless hosts don't keep detached processes alive).
 *
 * Sandboxes: `ctl` (planner + every checkpoint: checkpoints are CLI-only), researchers a-r1…, b-r1…
 * (r1 of each side stays on as side lead), and a locked-down judge.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Disk, Sandbox } from "disk";
import { archil, getJson, putJson, REGION } from "../lib/archil.js";
import { EventLog } from "../lib/events.js";
import { checkEgress, createAgentSandbox, destroySandbox, type SandboxCost } from "../agents/sandbox.js";
import { runResearcher, type ResearchTask } from "../agents/researcher.js";
import { runAgent } from "../agents/runner.js";
import { mergeSourceIndex, validateTask } from "../research/validate.js";
import { buildJudgeInput, type JudgeInput, type Rubric } from "../verdict/verdict.js";
import { checkPlan, createMatchupDisk, stamp, writeTasks, type Matchup, type Plan } from "../matchup/plan.js";
import { checkpoint, judgeStep, printVerdict, type JudgeStepResult } from "../matchup/steps.js";
import { applyBalanced, weightsRules } from "../matchup/weights.js";
import { putFight, registryDisk, type FightEntry } from "../registry/registry.js";
import { copyProfileToFight, finishProfile, loadProfileQuestions, profileState, profileTasks, restaurantDisk, sideEvents, startProfile, waitForProfile } from "../matchup/profile.js";


export const MATCHUP_STAGES = ["plan", "research", "leads", "judge"] as const;
export type MatchupStage = (typeof MATCHUP_STAGES)[number];

export type MatchupOptions = {
  a?: string;
  b?: string;
  category?: string;
  /** researchers per side (1–3) */
  researchers?: number;
  /** 1 researcher per side */
  cheap?: boolean;
  /** focus questions only: the general per-criterion questions come from the restaurant profiles */
  questionsMin?: number;
  questionsMax?: number;
  model?: string;
  judgeModel?: string;
  firewall?: boolean;
  broker?: boolean;
  noTemplate?: boolean;
  /** leave sandboxes running */
  keep?: boolean;
  /** resume an existing fight disk from a later stage */
  disk?: string;
  from?: MatchupStage;
  createdBy?: string;
  /** called once the fight's disk exists (the site sends the visitor there while the run continues) */
  onDisk?: (diskId: string) => void;
  /** write <runId>.json here (CLI); the site only logs */
  resultsDir?: string;
};

export type MatchupResult = {
  ok: boolean;
  outcome: "judged" | "aborted" | "failed";
  diskId?: string;
  runId: string;
  aborted?: string;
  error?: string;
  summary: Record<string, unknown>;
};

/** Drop keys set to undefined so they don't override the defaults. */
export const defined = <T extends object>(x: T): Partial<T> => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as Partial<T>;

export async function runMatchup(opts: MatchupOptions): Promise<MatchupResult> {
  const o = { researchers: 3, cheap: false, questionsMin: 1, questionsMax: 2, model: "sonnet", judgeModel: "sonnet", from: "plan" as MatchupStage, createdBy: "cli", ...defined(opts) };
  const STAGES = MATCHUP_STAGES;
  const from = STAGES.indexOf(o.from);
  if (from < 0) throw new Error(`from must be one of ${STAGES.join(", ")}`);
  if (from > 0 && !o.disk) throw new Error("resuming (from) needs a disk");
  if (!o.disk && (!o.a || !o.b || !o.category)) throw new Error("a, b and category are required");

  const runId = `mx-${stamp()}`;
  const perSide = o.cheap ? 1 : Math.max(1, Math.min(3, Number(o.researchers)));
  const live = new Set<Sandbox>();
  const costs: SandboxCost[] = [];
  const llm: { agent: string; stage: string; task?: string; cost_usd: number; turns?: number }[] = [];
  const phase: Record<string, number> = {};
  const archilOps: Record<string, number[]> = {};
  const t0 = performance.now();

  const sandboxOpts = { runId, useTemplate: !o.noTemplate, firewall: o.firewall, brokerAnthropicKey: o.broker };
  async function newSandbox(disk: Disk, agentId: string, subdirectory?: string): Promise<Sandbox> {
    const sb = await createAgentSandbox({ disk, agentId, ...sandboxOpts, egress: "research", subdirectory });
    live.add(sb);
    if (o.firewall) {
      const eg = await checkEgress(sb, { firewall: true, brokerAnthropicKey: o.broker });
      if (eg.yelp_blocked === false || eg.anthropic_via_broker === false) throw new Error(`egress policy not in effect on ${agentId}: ${eg.raw}`);
    }
    return sb;
  }
  async function retire(sb: Sandbox) {
    live.delete(sb);
    const c = await destroySandbox(sb);
    if (c) costs.push(c);
  }
  function noteOps(ops: Record<string, number>) {
    for (const [k, v] of Object.entries(ops)) (archilOps[k] ??= []).push(v);
  }
  /** Serialize orchestrator writes to shared files (sources/index.json) across concurrent researcher loops. */
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => (chain = chain.then(fn, fn)) as Promise<T>;

  let disk: Disk | undefined;
  let judged: JudgeStepResult | undefined;
  let aborted: string | undefined;

  async function run() {
    const t = (k: string, since: number) => (phase[k] = Math.round(performance.now() - since));

    // 1. Disk + inputs.
    let s = performance.now();
    let matchup: Matchup, rubric: Rubric;
    if (o.disk) {
      disk = await archil().disks.get(o.disk);
      matchup = (await getJson<Matchup>(disk, "matchup.json"))!;
      rubric = (await getJson<Rubric>(disk, "rubric.json"))!;
    } else {
      ({ disk, matchup, rubric } = await createMatchupDisk(o.a!, o.b!, o.category!, o.createdBy));
    }
    const events = new EventLog(disk, runId);
    console.log(`${matchup.restaurant_a} vs ${matchup.restaurant_b} — ${matchup.category}\n  disk ${disk.id} (${REGION}), ${perSide} researcher(s) per side\n`);
    try {
      o.onDisk?.(disk.id);
    } catch {}
    await events.emit({ agent: "orchestrator", role: "orchestrator", type: "run_started", milestone: "M2", disk_id: disk.id, researchers_per_side: perSide, from: STAGES[from] });

    // 2. Control sandbox + planner.
    const ctl = await newSandbox(disk, "ctl");
    t("setup_ms", s);
    const sbs = new Map<string, Sandbox>();
    let registry: JudgeInput;
    let tasks: ResearchTask[] = [];
    if (from <= STAGES.indexOf("research")) {
    s = performance.now();
    if (from === 0) {
    const [minQ, maxQ] = [Number(o.questionsMin), Number(o.questionsMax)];
    const planRun = await runAgent({
      sb: ctl, disk, events, agentId: "planner", role: "planner",
      systemPrompt: "planner.system", userPrompt: "planner.user",
      vars: {
        restaurant_a: matchup.restaurant_a, restaurant_b: matchup.restaurant_b, category: matchup.category, matchup_id: matchup.id,
        max_fetches: 6, min_q: minQ, max_q: maxQ, min_criteria: 4, fork_instruction: "",
        criteria_list: rubric.criteria.map((c) => `\`${c.key}\` (${c.measures})`).join("; "),
        weights_rules: await weightsRules(rubric, matchup.category),
      },
      locks: ["plan.json", "plan"], outputs: ["plan.json"], tools: "WebSearch,Bash,Read,Write,Edit", fetchDir: "plan",
      model: o.model, budgetUsd: 0.75, timeoutS: 300, brokerAnthropicKey: o.broker, transcriptKey: "log/agents/planner.jsonl",
    });
    llm.push({ agent: "planner", stage: "plan", cost_usd: planRun.usage.cost_usd ?? 0, turns: planRun.usage.num_turns });
    noteOps(planRun.archilMs);
    if (planRun.outcome !== "ok") throw new Error(`planner ${planRun.outcome} (exit ${planRun.exitCode}); see log/agents/planner.*`);
    const plan = (await getJson<Plan>(disk, "plan.json"))!;
    const closed = (["a", "b"] as const).filter((x) => plan.open_check?.[x]?.status === "closed");
    if (closed.length) {
      aborted = closed.map((x) => `${x === "a" ? matchup.restaurant_a : matchup.restaurant_b} isn't open in San Francisco (${plan.open_check[x].note})`).join("; ");
      await events.emit({ agent: "orchestrator", role: "orchestrator", type: "run_finished", outcome: "aborted", reason: aborted });
      return;
    }
    const planErrs = checkPlan(plan, rubric, minQ, maxQ);
    if (planErrs.length) throw new Error(`bad plan: ${planErrs.join("; ")}`);
    // The fight's Balanced card: weights the planner set for this focus (falls back to the standard ones if invalid).
    const balanced = await applyBalanced(disk, rubric, plan.weights, plan.weights_why, "planner", matchup.category);
    console.log(`  balanced weights (${balanced.source}): ${Object.entries(balanced.weights).map(([k, v]) => `${k} ${Math.round(v * 100)}`).join(", ")}${balanced.why ? ` — ${balanced.why}` : ""}`);
    tasks = await writeTasks(disk, plan, matchup, rubric);
    await events.emit({ agent: "orchestrator", role: "orchestrator", type: "planned", questions: plan.questions.length, tasks: tasks.length, open_check: plan.open_check });
    console.log(`  plan: ${plan.questions.map((q) => `${q.id}:${q.criterion}`).join(", ")}  (open: a=${plan.open_check.a.status}, b=${plan.open_check.b.status})`);
    await checkpoint(ctl, events, "planned");
    t("plan_ms", s);
    } else {
      // Resuming at research: rebuild the task list from the disk's tasks/*.json.
      // focus tasks only (<side>-0NN); profile tasks (<side>-1NN) are re-copied from the restaurant disks below
      const keys = (await disk.listObjects("tasks/")).objects.map((o) => o.key).filter((k) => /tasks\/[ab]-0\d\d\.json$/.test(k));
      for (const k of keys.sort()) {
        const tj = (await getJson<{ id: string; side: "a" | "b"; question: string; criterion: string }>(disk, k))!;
        tasks.push({ taskId: tj.id, side: tj.side, question: tj.question, criterion: tj.criterion, criterionDescription: rubric.criteria.find((c) => c.key === tj.criterion)?.measures ?? "" });
      }
    }

    // 3. Research, all in parallel:
    //  - each restaurant's profile (standard questions, one per criterion): reused from its restaurant disk if fresh,
    //    otherwise researched there by `perSide` researchers mounting just profiles/<rev>/; then copied onto this disk;
    //  - this fight's focus questions (planner): researched on this disk as before.
    s = performance.now();
    const minfo = { restaurantA: matchup.restaurant_a, restaurantB: matchup.restaurant_b, category: matchup.category };
    const outcomes: Record<string, string> = {};
    const pq = await loadProfileQuestions();
    const tag = runId.replace(/\D/g, "").slice(-4);
    const validate = (side: "a" | "b", agentId: string, taskId: string, extra: Record<string, unknown> = {}) =>
      serial(async () => {
        const v = await validateTask(disk!, side, agentId, taskId);
        await mergeSourceIndex(disk!, v);
        await events.emit({ agent: "orchestrator", role: "orchestrator", type: "validated", task: taskId, valid: v.valid.length, rejected: v.rejected.length, ...extra });
      });

    const profileSide = async (side: "a" | "b") => {
      const name = side === "a" ? matchup.restaurant_a : matchup.restaurant_b;
      const { entry, disk: rdisk } = await restaurantDisk(name);
      const state = profileState(entry, pq);
      const ptasks = profileTasks(name, rubric, pq);
      let rev: string;
      if (state === "fresh") {
        rev = entry.profile!.rev;
        await events.emit({ agent: "orchestrator", role: "orchestrator", type: "profile_reused", side, restaurant: name, restaurant_disk: rdisk.id, rev, researched_at: entry.profile!.updated_at, tasks: entry.profile!.tasks });
      } else {
        rev = await startProfile(entry, rdisk, state, ptasks, pq, runId);
        await events.emit({ agent: "orchestrator", role: "orchestrator", type: "profile_research_started", side, restaurant: name, restaurant_disk: rdisk.id, rev, reason: state });
        const pev = sideEvents(events, side);
        const pids = Array.from({ length: perSide }, (_, k) => `${side}-p${k + 1}-${tag}`);
        const psbs = await Promise.all(pids.map((id) => newSandbox(rdisk, id, `profiles/${rev}`)));
        try {
          await Promise.all(
            pids.map(async (agentId, k) => {
              const order = [...ptasks.slice(k), ...ptasks.slice(0, k)];
              for (const task of order) {
                const res = await runResearcher({
                  sb: psbs[k], disk: rdisk, events: pev, agentId, task, matchup: minfo, userPrompt: "profile.user",
                  model: o.model, budgetUsd: 0.75, timeoutS: 360, maxFetches: 8, brokerAnthropicKey: o.broker,
                });
                noteOps(res.archilMs);
                if (res.outcome === "claimed_elsewhere") continue;
                outcomes[task.taskId.replace(/^p-/, `${side}-`)] = `${res.outcome} by ${agentId}`;
                llm.push({ agent: agentId, stage: "profile", task: task.taskId, cost_usd: res.usage.cost_usd ?? 0, turns: res.usage.num_turns });
                if (res.outcome === "setup_error") break;
              }
            }),
          );
        } finally {
          await Promise.all(psbs.map((x) => retire(x)));
        }
        const done = await waitForProfile(rdisk, rev, ptasks); // another fight may still hold some of these tasks
        await finishProfile(entry, rdisk, rev, done);
        await events.emit({ agent: "orchestrator", role: "orchestrator", type: "profile_researched", side, restaurant: name, rev, tasks_done: done });
      }
      const c = await copyProfileToFight(rdisk, rev, disk!, side, name);
      for (const p of c.pairs) {
        outcomes[p.taskId] ??= `done (profile ${rev})`;
        await validate(side, p.agent, p.taskId, { from_profile: rev });
      }
      await events.emit({ agent: "orchestrator", role: "orchestrator", type: "profile_copied", side, restaurant: name, rev, tasks: c.pairs.length, files: c.files, bytes: c.bytes });
      return { side, name, reused: state === "fresh", rev, tasks: c.pairs.map((p) => p.taskId) };
    };

    const focusPerSide = Math.max(1, Math.min(perSide, Math.ceil(tasks.length / 2)));
    const ids = (["a", "b"] as const).flatMap((side) => Array.from({ length: focusPerSide }, (_, k) => ({ side, agentId: `${side}-r${k + 1}`, k })));
    const focusResearch = async () => {
      await Promise.all(ids.map(async (r) => sbs.set(r.agentId, await newSandbox(disk!, r.agentId))));
      await Promise.all(
        ids.map(async ({ side, agentId, k }) => {
          const mine = tasks.filter((x) => x.side === side);
          const order = [...mine.slice(k), ...mine.slice(0, k)]; // start at different tasks to reduce contention
          for (const task of order) {
            const res = await runResearcher({
              sb: sbs.get(agentId)!, disk: disk!, events, agentId, task, matchup: minfo,
              model: o.model, budgetUsd: 0.75, timeoutS: 360, maxFetches: 8, brokerAnthropicKey: o.broker,
            });
            noteOps(res.archilMs);
            if (res.outcome === "claimed_elsewhere") continue;
            outcomes[task.taskId] = `${res.outcome} by ${agentId}`;
            llm.push({ agent: agentId, stage: "research", task: task.taskId, cost_usd: res.usage.cost_usd ?? 0, turns: res.usage.num_turns });
            if (res.outcome === "setup_error") break;
            if (res.outcome === "done" || res.outcome === "failed") await validate(side as "a" | "b", agentId, task.taskId);
          }
        }),
      );
      // Retire every researcher: leads get fresh sandboxes (see below).
      await Promise.all(ids.map((r) => retire(sbs.get(r.agentId)!)));
    };

    const [profA, profB] = await Promise.all([profileSide("a"), profileSide("b"), focusResearch()]);
    for (const p of [profA, profB]) console.log(`  profile ${p.name}: ${p.reused ? `reused (rev ${p.rev})` : `researched (rev ${p.rev})`}, ${p.tasks.length} tasks`);
    const missing = tasks.filter((x: ResearchTask) => !outcomes[x.taskId]?.startsWith("done"));
    if (missing.length) console.log(`  ⚠ tasks not done: ${missing.map((x) => `${x.taskId} (${outcomes[x.taskId] ?? "never claimed"})`).join(", ")}`);
    registry = await buildJudgeInput(disk);
    await putJson(disk, "claims/index.json", registry);
    const valid = registry.claims.filter((c) => c.validation === "valid").length;
    console.log(`  research: ${tasks.length - missing.length}/${tasks.length} tasks, ${valid} valid / ${registry.claims.length} claims, contested: ${registry.contested.join(", ")}`);
    await checkpoint(ctl, events, "research_done");
    t("research_ms", s);
    } else {
      registry = (await getJson<JudgeInput>(disk, "claims/index.json")) ?? (await buildJudgeInput(disk));
    }
    if (from <= STAGES.indexOf("leads")) {
    // 4. Side leads: opening case, then a rebuttal after reading the other side's case. Each lead round runs in a fresh
    // sandbox: in both full runs (M2, Yank Sing vs Harbourview) the long-lived researcher sandbox's Archil client kept
    // reporting a server-side file as "does not exist" at the rebuttal checkout, even after invalidate-cache, while a
    // fresh client checked out the same path instantly. Forking from the template costs ~4 s.
    s = performance.now();
    const lead = (side: "a" | "b", round: "case" | "rebuttal") => {
      const opp = side === "a" ? "b" : "a";
      const path = round === "case" ? `case/${side}.md` : `rebuttals/${side}.md`;
      // Pre-create the lock target through the S3 API so it exists server-side before the lead checks it out
      // (belt and braces; the wrapper also syncs after creating a missing lock file).
      const ensure = disk!.headObject(path).then((h) => (h ? undefined : disk!.putObject(path, "", "text/markdown")));
      let sb: Sandbox | undefined;
      return ensure
        .then(async () => (sb = await newSandbox(disk!, `${side}-lead-${round === "case" ? "c" : "r"}`)))
        .then(() => runAgent({
        sb: sb!, disk: disk!, events, agentId: `${side}-lead`, role: "lead",
        systemPrompt: "lead.system", userPrompt: round === "case" ? "lead.case.user" : "lead.rebuttal.user",
        vars: {
          side, opp_side: opp, side_upper: side.toUpperCase(), category: matchup.category, contested: registry.contested.join(", "),
          restaurant: side === "a" ? matchup.restaurant_a : matchup.restaurant_b,
          opponent: side === "a" ? matchup.restaurant_b : matchup.restaurant_a,
          max_words: round === "case" ? 350 : 400,
          fork_instruction: "",
        },
        locks: [path], outputs: [path], tools: "Read,Glob,Grep,Write,Edit",
        model: o.model, budgetUsd: 0.5, timeoutS: 240, brokerAnthropicKey: o.broker,
        transcriptKey: `log/agents/${side}-lead-${round}.jsonl`,
      })).then(async (r) => {
        llm.push({ agent: `${side}-lead`, stage: round, cost_usd: r.usage.cost_usd ?? 0, turns: r.usage.num_turns });
        noteOps(r.archilMs);
        if (r.outcome !== "ok") throw new Error(`${side}-lead ${round} ${r.outcome}`);
        await events.emit({ agent: `${side}-lead`, role: "lead", type: round === "case" ? "case_written" : "rebuttal_written", path });
      }).finally(() => (sb ? retire(sb) : undefined));
    };
    await Promise.all([lead("a", "case"), lead("b", "case")]);
    await Promise.all([lead("a", "rebuttal"), lead("b", "rebuttal")]);
    await checkpoint(ctl, events, "rebuttals_done");
    t("leads_ms", s);
    }

    // 5. Judge (locked down), `verdict` checkpoint from ctl.
    s = performance.now();
    judged = await judgeStep({
      disk, events, runId, model: o.judgeModel!, budgetUsd: 1.5, timeoutS: 420, spotChecks: 3,
      firewall: o.firewall, broker: o.broker, checkpointFrom: ctl,
    });
    llm.push({ agent: "judge", stage: "judge", cost_usd: judged.result.usage.cost_usd ?? 0, turns: judged.result.usage.num_turns });
    noteOps(judged.result.archilMs);
    if (judged.sandboxCost) costs.push(judged.sandboxCost);
    t("judge_ms", s);
    await events.emit({ agent: "orchestrator", role: "orchestrator", type: "run_finished", outcome: "judged" });
    await events.flush();
  }

  let error: string | undefined;
  try {
    await run();
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    console.error(`\nMatchup failed: ${e instanceof Error ? (e.stack ?? e.message) : e}`);
  } finally {
    if (!o.keep) for (const sb of [...live]) await retire(sb);
    else if (live.size) console.log(`keep: left ${[...live].map((x) => x.name).join(", ")}`);
  }

  // Report.
  const wall = Math.round(performance.now() - t0);
  const llmTotal = llm.reduce((x, y) => x + y.cost_usd, 0);
  const sbTotal = costs.reduce((x, y) => x + y.cost_usd, 0);
  const sbList = costs.reduce((x, y) => x + y.list_usd, 0);
  const med = (xs: number[]) => [...xs].sort((p, q) => p - q)[Math.floor(xs.length / 2)];
  if (aborted) console.log(`\nAborted: ${aborted}`);
  if (judged) printVerdict(judged);
  // Record the run's cost on its registry entry (admin page / daily spend). Runs can resume, so costs add up.
  if (disk && process.env.SFF_REGISTRY_DISK) {
    try {
      const reg = await registryDisk();
      const m = await getJson<Matchup>(disk, "matchup.json");
      const prev = await getJson<FightEntry & { cost_usd?: number; runs?: number }>(reg, `fights/${m?.id}.json`);
      if (m) await putFight({ ...(prev ?? { id: m.id, disk: disk.id, a: m.restaurant_a, b: m.restaurant_b, category: m.category, created_at: m.created_at }), cost_usd: Math.round(((prev?.cost_usd ?? 0) + llmTotal + sbList) * 1000) / 1000, runs: (prev?.runs ?? 0) + 1, last_outcome: judged ? "judged" : aborted ? "aborted" : "failed", created_by: m.created_by } as FightEntry);
    } catch (e) {
      console.error(`  ! could not record cost in the registry: ${e}`);
    }
  }
  console.log(`\nCost: LLM $${llmTotal.toFixed(3)} (${llm.length} agent runs) + sandboxes ${sbTotal.toFixed(4)} billed / ${sbList.toFixed(4)} at list price (${costs.length} sandboxes, ${costs.some((c) => c.source === "estimate") ? "estimated" : "from API"}) → ${(llmTotal + sbList).toFixed(3)} per matchup at list price`);
  console.log(`Time: ${(wall / 1000).toFixed(0)} s total · ${Object.entries(phase).map(([k, v]) => `${k.replace("_ms", "")} ${(v / 1000).toFixed(0)}s`).join(" · ")}`);
  console.log(`Archil ops (in-guest median ms): ${Object.entries(archilOps).map(([k, v]) => `${k}=${med(v)}${v.length > 1 ? ` (n=${v.length})` : ""}`).join(", ")}`);
  const summary = { runId, diskId: disk?.id, region: REGION, perSide, aborted, error, wall_ms: wall, phase, llm, llmTotal, costs, sbTotal, sbList, archilOps, verdict: judged?.verdict, decisions: judged?.decisions, problems: judged?.problems };
  if (o.resultsDir) {
    await mkdir(o.resultsDir, { recursive: true });
    await writeFile(path.join(o.resultsDir, `${runId}.json`), JSON.stringify(summary, null, 2));
    console.log(`Results: ${path.join(o.resultsDir, `${runId}.json`)}${disk ? `   Disk: ${disk.id}` : ""}`);
  }
  return { ok: !error, outcome: judged ? "judged" : aborted ? "aborted" : "failed", diskId: disk?.id, runId, aborted, error, summary };
}
