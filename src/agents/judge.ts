import { readFile } from "node:fs/promises";
import { asset } from "../lib/assets.js";
import type { Disk, Sandbox } from "disk";
import { MNT, sh } from "../lib/archil.js";
import type { EventLog } from "../lib/events.js";
import type { JudgeInput } from "../verdict/verdict.js";
import { render, type AgentUsage } from "./researcher.js";
import { agentEnv, uploadText } from "./sandbox.js";

export type JudgeOptions = {
  sb: Sandbox;
  disk: Disk;
  events: EventLog;
  input: JudgeInput;
  model: string;
  budgetUsd: number;
  timeoutS: number;
  minSpotChecks: number;
  forkInstruction?: string;
  brokerAnthropicKey?: boolean;
  /** where to store the transcript on `disk` (default log/agents/judge) */
  transcriptPrefix?: string;
};

export type JudgeResult = {
  exitCode: number;
  outcome: "ok" | "failed" | "lost_lock" | "setup_error";
  usage: AgentUsage;
  snapshotsOpened: number;
  archilMs: Record<string, number>;
};

/** Run the judge via sff-run-judge.sh, streaming its events into the matchup's event log. */
export async function runJudge(o: JudgeOptions): Promise<JudgeResult> {
  const { sb, events, input } = o;
  const runDir = "/opt/sff/run/judge";
  const vars = {
    restaurant_a: input.matchup.restaurant_a,
    restaurant_b: input.matchup.restaurant_b,
    category: input.matchup.category,
    matchup_id: input.matchup.id,
    contested: input.contested.join(", "),
    claim_count: input.claims.length,
    min_spot_checks: o.minSpotChecks,
    fork_instruction: o.forkInstruction ? `\nThis is a fork. Extra instruction: **${o.forkInstruction}**\n` : "",
  };
  await sh(sb, `mkdir -p ${runDir}`);
  await uploadText(sb, `${runDir}/system.md`, render(await readFile(asset("prompts/judge.system.md"), "utf8"), vars));
  await uploadText(sb, `${runDir}/user.md`, render(await readFile(asset("prompts/judge.user.md"), "utf8"), vars));

  const usage: AgentUsage = {};
  const archilMs: Record<string, number> = {};
  const transcript: string[] = [];
  const opened = new Set<string>();
  const onLine = (line: string) => {
    if (line.startsWith("@@sff ")) {
      try {
        const { type, agent: _a, ts: _t, ...rest } = JSON.parse(line.slice(6));
        for (const [k, v] of Object.entries(rest)) if (k.endsWith("_ms") || k === "ms") archilMs[`${type}.${k}`] = v as number;
        void events.emit({ agent: "judge", role: "judge", type, ...rest });
      } catch {
        /* ignore malformed */
      }
      return;
    }
    if (!line.trim()) return;
    transcript.push(line);
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.type === "assistant") {
      for (const p of m.message?.content ?? []) {
        // Spot checks happen via Read of a snapshot or a Grep across evidence/ (the judge greps for its quotes).
        if (p.type !== "tool_use") continue;
        if (p.name === "Read" && /snapshots\//.test(p.input?.file_path ?? "")) opened.add(p.input.file_path);
        if (p.name === "Grep" && /evidence/.test(p.input?.path ?? "")) opened.add(`grep:${p.input.pattern}`);
      }
    } else if (m.type === "result") {
      Object.assign(usage, {
        cost_usd: m.total_cost_usd,
        num_turns: m.num_turns,
        duration_ms: m.duration_ms,
        input_tokens: m.usage?.input_tokens,
        output_tokens: m.usage?.output_tokens,
        cache_read_input_tokens: m.usage?.cache_read_input_tokens,
        cache_creation_input_tokens: m.usage?.cache_creation_input_tokens,
      });
      void events.emit({ agent: "judge", role: "judge", type: "agent_usage", ...usage, snapshots_opened: opened.size });
    }
  };

  const r = await sh(sb, "/opt/sff/bin/sff-run-judge.sh", {
    onLine,
    timeoutSeconds: o.timeoutS + 120,
    env: {
      SFF_MNT: MNT,
      SFF_MODEL: o.model,
      SFF_BUDGET_USD: String(o.budgetUsd),
      SFF_TIMEOUT_S: String(o.timeoutS),
      ...agentEnv({ brokerAnthropicKey: o.brokerAnthropicKey }),
    },
  });
  const tp = o.transcriptPrefix ?? "log/agents/judge";
  await o.disk.putObject(`${tp}.jsonl`, transcript.join("\n") + "\n", "application/x-ndjson");
  if (r.stderr.trim()) await o.disk.putObject(`${tp}.stderr.txt`, r.stderr, "text/plain");

  const outcome: JudgeResult["outcome"] = r.exitCode === 0 ? "ok" : r.exitCode === 75 ? "lost_lock" : r.exitCode === 4 ? "failed" : "setup_error";
  return { exitCode: r.exitCode, outcome, usage, snapshotsOpened: opened.size, archilMs };
}
