import type { Disk, Sandbox } from "disk";
import { getJson, MNT, ms, putJson, sh } from "../lib/archil.js";
import type { EventLog } from "../lib/events.js";
import { checkEgress, createAgentSandbox, destroySandbox, type SandboxCost } from "../agents/sandbox.js";
import { runJudge, type JudgeResult } from "../agents/judge.js";
import { buildJudgeInput, checkVerdict, decideAllPresets, type JudgeInput, type Rubric, type Verdict } from "../verdict/verdict.js";
import { stamp } from "./plan.js";

/**
 * Take a checkpoint of the matchup disk from a sandbox that has it mounted (checkpoints are created with the CLI from a mounted client).
 * Names must be unique per branch, so on a clash we suffix a timestamp. Returns the in-guest time.
 */
export async function checkpoint(sb: Sandbox, events: EventLog, name: string): Promise<{ name: string; ok: boolean; ms?: number }> {
  // A checkpoint failure (e.g. a control-plane connection drop, seen in M2) is recorded, not fatal: the run's data is
  // already durable on the disk, and the checkpoint can be taken again later.
  const run = (n: string) =>
    sh(sb, `s=$(date +%s%N); archil checkpoints create ${MNT} ${n} >/tmp/cp.out 2>&1; rc=$?; echo "ms=$(( ($(date +%s%N)-s)/1000000 ))"; cat /tmp/cp.out; exit $rc`).catch(
      (e: unknown) => ({ exitCode: -1, stdout: `exec failed: ${e instanceof Error ? e.message : e}`, stderr: "" }),
    );
  let r = await run(name);
  if (r.exitCode !== 0) {
    name = `${name}-${stamp()}`;
    r = await run(name);
  }
  const t = Number(r.stdout.match(/ms=(\d+)/)?.[1]);
  const ok = r.exitCode === 0;
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "checkpoint_created", name, ok, checkpoint_ms: t, error: ok ? undefined : r.stdout.trim() });
  return { name, ok, ms: t };
}

export type JudgeStepOptions = {
  disk: Disk;
  events: EventLog;
  runId: string;
  model: string;
  budgetUsd: number;
  timeoutS: number;
  spotChecks: number;
  firewall?: boolean;
  broker?: boolean;
  /** take the `verdict` checkpoint from this sandbox (the matchup's control sandbox); default: the judge's own */
  checkpointFrom?: Sandbox;
  noCheckpoint?: boolean;
  keep?: boolean;
  forkInstruction?: string;
};

export type JudgeStepResult = {
  input: JudgeInput;
  verdict: Verdict;
  problems: string[];
  decisions: ReturnType<typeof decideAllPresets>;
  result: JudgeResult;
  timings: Record<string, number>;
  sandboxCost?: SandboxCost;
};

/** Compile the claim registry, judge in a locked-down sandbox, check the verdict, checkpoint `verdict`. */
export async function judgeStep(o: JudgeStepOptions): Promise<JudgeStepResult> {
  const { disk, events } = o;
  const timings: Record<string, number> = {};
  const rubric = (await getJson<Rubric>(disk, "rubric.json"))!;
  const input = await buildJudgeInput(disk);
  await putJson(disk, "claims/index.json", input);
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "judge_started", claims: input.claims.length, contested: input.contested });

  let sb: Sandbox | undefined;
  try {
    // Locked-down judge sandbox: Anthropic API only (brokered), no open web — it judges what's on the disk.
    [sb, timings.judge_sandbox_ready_ms] = await ms(() =>
      createAgentSandbox({ disk, agentId: "judge", runId: o.runId, useTemplate: true, firewall: o.firewall, egress: "lockdown", brokerAnthropicKey: o.broker, timings }),
    );
    if (o.firewall) {
      const eg = await checkEgress(sb, { firewall: false, brokerAnthropicKey: o.broker });
      console.log(`  judge egress check (lockdown): ${eg.raw}`);
      if (eg.open_web_ok) throw new Error("lockdown policy not in effect: judge sandbox can reach the open web");
      if (o.broker && !eg.anthropic_via_broker) throw new Error("Anthropic API not reachable through the broker");
    }

    const [result, judgeMs] = await ms(() =>
      runJudge({ sb: sb!, disk, events, input, model: o.model, budgetUsd: o.budgetUsd, timeoutS: o.timeoutS, minSpotChecks: o.spotChecks, brokerAnthropicKey: o.broker, forkInstruction: o.forkInstruction }),
    );
    timings.judge_ms = judgeMs;
    if (result.outcome !== "ok") throw new Error(`judge ${result.outcome} (exit ${result.exitCode}); see log/agents/judge.*`);

    // S3 API reads are strongly consistent once the judge's sync returned. The model rounds or invents timestamps,
    // so the orchestrator owns judged_at (the judge has checked in, so writing is safe).
    const verdict = (await getJson<Verdict>(disk, "verdict.json"))!;
    verdict.judged_at = new Date().toISOString();
    await putJson(disk, "verdict.json", verdict);
    const problems = checkVerdict(verdict, input);

    if (!o.noCheckpoint) await checkpoint(o.checkpointFrom ?? sb, events, "verdict");
    const out: JudgeStepResult = { input, verdict, problems, decisions: decideAllPresets(verdict, rubric), result, timings };
    if (!o.keep) {
      out.sandboxCost = await destroySandbox(sb);
      sb = undefined;
    }
    return out;
  } finally {
    if (sb && !o.keep) await destroySandbox(sb); // only on failure
  }
}

export function printVerdict(r: Pick<JudgeStepResult, "input" | "verdict" | "decisions" | "problems" | "result">) {
  const { input, verdict: v, decisions } = r;
  const name = { a: input.matchup.restaurant_a, b: input.matchup.restaurant_b, draw: "Draw" } as const;
  if (r.problems.length) console.log(`\n⚠ verdict problems:\n  - ${r.problems.join("\n  - ")}`);
  console.log(`\nREF: ${v.ref_closing}`);
  for (const k of v.contested) {
    const s = v.scores[k];
    console.log(`\n  ${k.toUpperCase()}  ${name.a} ${s.a} – ${s.b} ${name.b}\n    ref: "${s.ref_call}"\n    why: ${s.why}`);
  }
  if (v.flags?.length) console.log(`\n  Fouls:\n${v.flags.map((f) => `    - ${f.claim_id} (${f.side}, ${f.issue}, -${f.deduction}): ${f.note}`).join("\n")}`);
  console.log(`\n  Judge's take: ${v.judges_take}`);
  console.log(`\n  Decision by preset (computed by the app, not the judge):`);
  for (const d of Object.values(decisions)) console.log(`    ${d.label.padEnd(11)} ${name.a} ${d.a.toFixed(2)} – ${d.b.toFixed(2)} ${name.b}  → ${name[d.winner]}`);
  if (new Set(Object.values(decisions).map((d) => d.winner)).size > 1) console.log(`    (the winner flips depending on the preset)`);
  console.log(`\n  Spot checks: ${v.spot_checks?.length ?? 0} recorded, ${r.result.snapshotsOpened} snapshot reads/greps · judge LLM $${r.result.usage.cost_usd?.toFixed(4)}`);
}
