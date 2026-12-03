/**
 * M5 — fork a judged fight: "what if…?" from one of its checkpoints, on an Archil branch.
 *
 *   npm run fork -- --disk dsk-… --from research_done|rebuttals_done --instruction "Ignore anything older than 2024"
 *                   [--name fork-…] [--firewall --broker]
 *   npm run fork -- --disk dsk-… --name fork-… --resume      re-mount the existing branch and run only what's missing
 *
 *  1. `createBranch` from the parent's checkpoint: the branch has exactly the disk as it was after that round.
 *  2. One single-use token per sandbox. Each agent sandbox mounts the *branch* with its token (sandbox mounts and the
 *     S3 API can't address branches); the mount uses the token up, so one an agent finds in /proc can't mount again.
 *     Tokens are revoked only after the run: revoking (or a token expiring) cuts off live mounts made with it.
 *  3. Re-run the rounds after the checkpoint on the branch with the instruction: from research_done → both cases,
 *     both rebuttals, judge; from rebuttals_done → judge only. Leads and judge have no web or shell tools.
 *  4. Checkpoint `verdict` on the branch; mirror the fork's outputs to `forks/<name>/` on the parent disk (that's
 *     what the site reads) and record the fork in `forks/<name>/fork.json`.
 */
import { parseArgs } from "node:util";
import type { Sandbox } from "disk";
import { archil, getJson, getText, MNT, putJson, REGION, sh, shq } from "../src/lib/archil.js";
import { EventLog } from "../src/lib/events.js";
import { createAgentSandbox, destroySandbox, type SandboxCost } from "../src/agents/sandbox.js";
import { runAgent } from "../src/agents/runner.js";
import { runJudge } from "../src/agents/judge.js";
import { stamp, type Matchup } from "../src/matchup/plan.js";
import { checkVerdict, decide, type JudgeInput, type Rubric, type Verdict } from "../src/verdict/verdict.js";

const { values: a } = parseArgs({
  options: {
    disk: { type: "string" },
    from: { type: "string", default: "research_done" },
    instruction: { type: "string" },
    name: { type: "string" },
    model: { type: "string", default: "sonnet" },
    firewall: { type: "boolean", default: false },
    broker: { type: "boolean", default: false },
    resume: { type: "boolean", default: false },
    by: { type: "string", default: "cli" },
  },
});
const FROM = ["research_done", "rebuttals_done"] as const;
type From = (typeof FROM)[number];
if (a.resume && a.disk && a.name) {
  // fill from/instruction from the existing fork record below
} else if (!a.disk || !a.instruction || !FROM.includes(a.from as From)) {
  console.error('usage: npm run fork -- --disk dsk-… --from research_done|rebuttals_done --instruction "…"');
  process.exit(2);
}
let from = a.from as From;
let instruction = (a.instruction ?? "").replace(/\s+/g, " ").trim().slice(0, 240);
const name = a.name ?? `fork-${stamp()}`;
if (!/^[A-Za-z0-9_-]{1,100}$/.test(name)) throw new Error("bad fork name");
const runId = `fk-${stamp()}`;
const disk = await archil().disks.get(a.disk);
const base = `forks/${name}`;
const events = new EventLog(disk, runId, true, `${base}/events.jsonl`);
const sandboxes: Sandbox[] = [];
const costs: SandboxCost[] = [];
const llm: { agent: string; cost_usd: number }[] = [];
const t0 = performance.now();

type ForkRecord = {
  name: string; parent_disk: string; from: From; forked_by?: string; checkpoint: string; instruction: string; branch: string;
  status: "running" | "judged" | "failed"; created_at: string; finished_at?: string; error?: string;
  parent_winner?: string; winner?: string; score?: { a: number; b: number }; flipped?: boolean; cost_usd?: number;
};
const prior = a.resume ? await getJson<ForkRecord>(disk, `${base}/fork.json`) : null;
if (a.resume && !prior) throw new Error(`no fork ${name} on ${disk.id} to resume`);
if (prior) ({ from, instruction } = prior);
const rec: ForkRecord = prior
  ? { ...prior, status: "running", error: undefined, finished_at: undefined }
  : { name, parent_disk: disk.id, from, forked_by: a.by, checkpoint: "", instruction, branch: name, status: "running", created_at: new Date().toISOString() };
const save = () => putJson(disk, `${base}/fork.json`, rec);

const tokenIds: string[] = [];
/** Longest fork so far ≈ 12 min (4 lead rounds ≤ 4 min each in pairs + judge ≤ 7 min); a token expiring mid-run cuts the mount off. */
const TOKEN_TTL = "2h";
try {
  const m = (await getJson<Matchup>(disk, "matchup.json"))!;
  const rubric = (await getJson<Rubric>(disk, "rubric.json"))!;
  // The parent's checkpoint for that round (a name clash once got a timestamp suffix, so match the prefix).
  const parentEvents = ((await getText(disk, "log/events.jsonl")) ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const cp = parentEvents.filter((e) => e.type === "checkpoint_created" && e.ok !== false && String(e.name).startsWith(from)).at(-1)?.name as string | undefined;
  if (!cp) throw new Error(`parent has no successful '${from}' checkpoint`);
  rec.checkpoint = cp;
  await save();
  console.log(`${m.restaurant_a} vs ${m.restaurant_b} — fork "${instruction}" from ${cp} (${disk.id}, ${REGION})`);
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "run_started", fork: name, from: cp, instruction, resumed: !!prior });

  // 1. Branch from the checkpoint (a resume re-mounts the branch it already has).
  let t = performance.now();
  if (!prior) {
    await disk.createBranch({ name, fromCheckpoint: cp });
    await events.emit({ agent: "orchestrator", role: "orchestrator", type: "branch_created", branch: name, from: cp, ms: Math.round(performance.now() - t) });
  }
  // Resume: if both rebuttals were already written on the branch (and mirrored), only the judge is left.
  const rebutted = prior && (await disk.headObject(`${base}/rebuttals/a.md`)) && (await disk.headObject(`${base}/rebuttals/b.md`));
  const argue = from === "research_done" && !rebutted;

  // 2. Sandboxes on the branch: create all, mount each with its own single-use token, then run agents.
  const roles = argue ? ["a-lead-c", "b-lead-c", "a-lead-r", "b-lead-r", "judge"] : ["judge"];
  // One token per sandbox: single use (consumed by that sandbox's mount). Don't revoke or let it expire mid-run — the
  // server cuts off live mounts when their token is removed or expires — so the TTL covers the longest fork with room
  // to spare, and the tokens are revoked in the cleanup below.
  const toks = new Map<string, { token: string; identifier: string }>();
  for (const role of roles) {
    const u = (await disk.addUser({ type: "token", nickname: `fork ${name} ${role}`, ttl: TOKEN_TTL, oneUse: true })) as { token?: string; identifier?: string };
    if (!u.token || !u.identifier) throw new Error("server did not return a token");
    toks.set(role, { token: u.token, identifier: u.identifier });
    tokenIds.push(u.identifier);
  }
  const sbs = new Map<string, Sandbox>();
  await Promise.all(
    roles.map(async (role) => {
      const tok = toks.get(role)!;
      const sb = await createAgentSandbox({ disk, agentId: role, runId, useTemplate: true, noMount: true, firewall: a.firewall, egress: "research", brokerAnthropicKey: a.broker });
      sandboxes.push(sb);
      const r = await sh(sb, `mkdir -p ${MNT} && s=$(date +%s%N); archil mount ${disk.id} ${MNT} --region ${REGION} --branch ${shq(name)} --conditional >/tmp/mount.out 2>&1; rc=$?; echo "ms=$(( ($(date +%s%N)-s)/1000000 ))"; exit $rc`, { env: { ARCHIL_MOUNT_TOKEN: tok.token } });
      if (r.exitCode) throw new Error(`branch mount failed on ${role}: ${r.stdout}${r.stderr}`);
      sbs.set(role, sb);
      await events.emit({ agent: role.startsWith("judge") ? "judge" : role.slice(0, 6), role: "orchestrator", type: "branch_mounted", sandbox: role, ms: Number(r.stdout.match(/ms=(\d+)/)?.[1]) });
    }),
  );

  const read = async (sb: Sandbox, path: string) => {
    const r = await sh(sb, `cat ${shq(`${MNT}/${path}`)}`);
    if (r.exitCode) throw new Error(`can't read ${path} on the branch`);
    return r.stdout;
  };
  // Never mirror anything that contains a mount token.
  const mirror = async (key: string, body: string) => {
    if ([...toks.values()].some((x) => body.includes(x.token))) throw new Error(`refusing to publish ${key}: contains the mount token`);
    await disk.putObject(`${base}/${key}`, body, key.endsWith(".json") ? "application/json" : "text/markdown");
  };
  const forkLine = `\n**This is a fork ("what if…?").** Extra instruction from the viewer: **${instruction}**\n`;

  // 3a. Cases + rebuttals on the branch (fresh sandbox per round).
  if (argue) {
    const registry = JSON.parse(await read(sbs.get("judge")!, "claims/index.json")) as JudgeInput;
    const lead = async (side: "a" | "b", round: "case" | "rebuttal") => {
      const opp = side === "a" ? "b" : "a";
      const path = round === "case" ? `case/${side}.md` : `rebuttals/${side}.md`;
      const sb = sbs.get(`${side}-lead-${round === "case" ? "c" : "r"}`)!;
      const r = await runAgent({
        sb, disk, events, agentId: `${side}-lead`, role: "lead",
        systemPrompt: "lead.system", userPrompt: round === "case" ? "lead.case.user" : "lead.rebuttal.user",
        vars: {
          side, opp_side: opp, side_upper: side.toUpperCase(), category: m.category, contested: registry.contested.join(", "),
          restaurant: side === "a" ? m.restaurant_a : m.restaurant_b, opponent: side === "a" ? m.restaurant_b : m.restaurant_a,
          max_words: round === "case" ? 350 : 400, fork_instruction: forkLine,
        },
        locks: [path], outputs: [path], tools: "Read,Glob,Grep,Write,Edit",
        model: a.model!, budgetUsd: 0.5, timeoutS: 240, brokerAnthropicKey: a.broker,
        transcriptKey: `${base}/log/agents/${side}-lead-${round}.jsonl`,
      });
      llm.push({ agent: `${side}-lead-${round}`, cost_usd: r.usage.cost_usd ?? 0 });
      if (r.outcome !== "ok") throw new Error(`${side}-lead ${round} ${r.outcome}`);
      await mirror(path, await read(sb, path));
      await events.emit({ agent: `${side}-lead`, role: "lead", type: round === "case" ? "case_written" : "rebuttal_written", path });
    };
    await Promise.all([lead("a", "case"), lead("b", "case")]);
    await Promise.all([lead("a", "rebuttal"), lead("b", "rebuttal")]);
    const cpr = await sh(sbs.get("judge")!, `archil invalidate-cache ${MNT}; archil checkpoints create ${MNT} rebuttals_done`);
    await events.emit({ agent: "orchestrator", role: "orchestrator", type: "checkpoint_created", name: "rebuttals_done", ok: cpr.exitCode === 0, branch: name });
  }

  // 3b. Judge on the branch (it sees the fork's cases/rebuttals, or the parent's when forking from rebuttals_done).
  const jsb = sbs.get("judge")!;
  await sh(jsb, `archil invalidate-cache ${MNT}`);
  const input = JSON.parse(await read(jsb, "claims/index.json")) as JudgeInput;
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "judge_started", claims: input.claims.length, contested: input.contested });
  const jr = await runJudge({ sb: jsb, disk, events, input, model: a.model!, budgetUsd: 1.5, timeoutS: 420, minSpotChecks: 3, brokerAnthropicKey: a.broker, forkInstruction: instruction, transcriptPrefix: `${base}/log/agents/judge` });
  llm.push({ agent: "judge", cost_usd: jr.usage.cost_usd ?? 0 });
  if (jr.outcome !== "ok") throw new Error(`judge ${jr.outcome}`);
  const verdict = JSON.parse(await read(jsb, "verdict.json")) as Verdict;
  verdict.judged_at = new Date().toISOString();
  const problems = checkVerdict(verdict, input);
  if (problems.length) console.log(`  ⚠ verdict problems: ${problems.join("; ")}`);
  await mirror("verdict.json", JSON.stringify(verdict, null, 2) + "\n");
  const cpv = await sh(jsb, `archil checkpoints create ${MNT} verdict`);
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "checkpoint_created", name: "verdict", ok: cpv.exitCode === 0, branch: name });
  await events.emit({ agent: "judge", role: "judge", type: "verdict_written" });

  // 4. Record the outcome next to the parent's (same Balanced weights → a fair "did it flip?").
  const w = rubric.presets.balanced?.weights ?? Object.values(rubric.presets)[0].weights;
  const parent = await getJson<Verdict>(disk, "verdict.json");
  const d = decide(verdict, w);
  const p = parent ? decide(parent, w) : undefined;
  Object.assign(rec, { status: "judged", finished_at: new Date().toISOString(), winner: d.winner, score: { a: d.a, b: d.b }, parent_winner: p?.winner, flipped: p ? p.winner !== d.winner : undefined });
} catch (e) {
  rec.status = "failed";
  rec.error = e instanceof Error ? e.message : String(e);
  console.error(`Fork failed: ${rec.error}`);
} finally {
  // Sandboxes first (their mounts end with them), then the tokens.
  for (const sb of sandboxes) {
    const c = await destroySandbox(sb);
    if (c) costs.push(c);
  }
  const revoked = (await Promise.all(tokenIds.map((id) => disk.removeTokenUser(id).then(() => 1, () => 0)))).reduce<number>((x, y) => x + y, 0);
  if (tokenIds.length) await events.emit({ agent: "orchestrator", role: "orchestrator", type: "token_revoked", mounts: tokenIds.length, revoked, one_use: true, ttl: TOKEN_TTL });
  const llmUsd = llm.reduce((s, x) => s + x.cost_usd, 0);
  rec.cost_usd = Math.round((llmUsd + costs.reduce((s, c) => s + (c.list_usd ?? c.cost_usd ?? 0), 0)) * 1000) / 1000;
  rec.finished_at ??= new Date().toISOString();
  await save();
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "run_finished", outcome: rec.status, fork: name, cost_usd: rec.cost_usd });
  await events.emit({ agent: "orchestrator", role: "orchestrator", type: "fork_finished", winner: rec.winner, flipped: rec.flipped });
  await events.flush();
  console.log(`\nFork ${name}: ${rec.status}${rec.winner ? ` · winner ${rec.winner}${rec.flipped ? " (FLIPPED)" : ""} ${rec.score?.a.toFixed(2)}–${rec.score?.b.toFixed(2)}` : ""} · $${rec.cost_usd} · ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  process.exit(rec.status === "judged" ? 0 : 1);
}
