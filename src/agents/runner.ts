import { readFile } from "node:fs/promises";
import { asset } from "../lib/assets.js";
import type { Disk, Sandbox } from "disk";
import { MNT, sh } from "../lib/archil.js";
import type { EventLog, SffEvent } from "../lib/events.js";
import { render, type AgentUsage } from "./researcher.js";
import { agentEnv, uploadText } from "./sandbox.js";

export type AgentRun = {
  exitCode: number;
  outcome: "ok" | "failed" | "locked_elsewhere" | "lost_lock" | "setup_error";
  usage: AgentUsage;
  archilMs: Record<string, number>;
  tools: Record<string, number>;
};

/**
 * Turns a wrapper's output into events: "@@sff {json}" lines are the wrapper's Archil-side events (with in-guest op
 * timings); everything else is Claude Code stream-json, from which we take tool counts and final usage.
 */
export function streamParser(events: EventLog, agent: string, role: SffEvent["role"], extra: Record<string, unknown> = {}) {
  const usage: AgentUsage = {};
  const archilMs: Record<string, number> = {};
  const tools: Record<string, number> = {};
  const transcript: string[] = [];
  const onLine = (line: string) => {
    if (line.startsWith("@@sff ")) {
      try {
        const { type, agent: _a, ts: _t, ...rest } = JSON.parse(line.slice(6));
        for (const [k, v] of Object.entries(rest)) if (k.endsWith("_ms") && typeof v === "number") archilMs[`${type}.${k}`] = v;
        void events.emit({ agent, role, type, ...extra, ...rest });
      } catch {
        /* malformed line */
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
      for (const p of m.message?.content ?? []) if (p.type === "tool_use") tools[p.name] = (tools[p.name] ?? 0) + 1;
    } else if (m.type === "result") {
      Object.assign(usage, {
        cost_usd: m.total_cost_usd,
        num_turns: m.num_turns,
        duration_ms: m.duration_ms,
        input_tokens: m.usage?.input_tokens,
        output_tokens: m.usage?.output_tokens,
        cache_read_input_tokens: m.usage?.cache_read_input_tokens,
        cache_creation_input_tokens: m.usage?.cache_creation_input_tokens,
        web_search_requests: tools.WebSearch ?? 0,
      });
      void events.emit({ agent, role, type: "agent_usage", ...extra, ...usage });
    }
  };
  return { onLine, usage, archilMs, tools, transcript };
}

export type GenericAgent = {
  sb: Sandbox;
  disk: Disk;
  events: EventLog;
  agentId: string;
  role: SffEvent["role"];
  /** prompts/<name>.md files and the vars to render into them */
  systemPrompt: string;
  userPrompt: string;
  vars: Record<string, string | number>;
  /** paths (relative to the disk root) to `archil checkout` for the run; created if missing */
  locks: string[];
  /** paths that must exist (and parse, if .json) for success */
  outputs: string[];
  tools: string;
  cwd?: string;
  /** directory for sff-fetch snapshots + fetch log, if the agent may read the web */
  fetchDir?: string;
  model: string;
  budgetUsd: number;
  timeoutS: number;
  brokerAnthropicKey?: boolean;
  transcriptKey: string;
};

/** Run a single-shot agent through sff-run-agent.sh (lock → agent → validate outputs → sync → checkin). */
export async function runAgent(o: GenericAgent): Promise<AgentRun> {
  const runDir = `/opt/sff/run/${o.agentId}`;
  await sh(o.sb, `mkdir -p ${runDir}`);
  await uploadText(o.sb, `${runDir}/system.md`, render(await readFile(asset(`prompts/${o.systemPrompt}.md`), "utf8"), o.vars));
  await uploadText(o.sb, `${runDir}/user.md`, render(await readFile(asset(`prompts/${o.userPrompt}.md`), "utf8"), o.vars));

  const p = streamParser(o.events, o.agentId, o.role);
  const r = await sh(o.sb, "/opt/sff/bin/sff-run-agent.sh", {
    onLine: p.onLine,
    timeoutSeconds: o.timeoutS + 120,
    env: {
      SFF_MNT: MNT,
      SFF_AGENT_ID: o.agentId,
      SFF_LOCKS: o.locks.join(" "),
      SFF_OUTPUTS: o.outputs.join(" "),
      SFF_TOOLS: o.tools,
      ...(o.cwd ? { SFF_CWD: o.cwd } : {}),
      ...(o.fetchDir ? { SFF_AGENT_DIR: o.fetchDir } : {}),
      SFF_MODEL: o.model,
      SFF_BUDGET_USD: String(o.budgetUsd),
      SFF_TIMEOUT_S: String(o.timeoutS),
      ...agentEnv({ brokerAnthropicKey: o.brokerAnthropicKey }),
    },
  });
  await o.disk.putObject(o.transcriptKey, p.transcript.join("\n") + "\n", "application/x-ndjson");
  if (r.stderr.trim()) await o.disk.putObject(o.transcriptKey.replace(/\.jsonl$/, ".stderr.txt"), r.stderr, "text/plain");

  const outcome: AgentRun["outcome"] =
    r.exitCode === 0 ? "ok" : r.exitCode === 3 ? "locked_elsewhere" : r.exitCode === 75 ? "lost_lock" : r.exitCode === 4 ? "failed" : "setup_error";
  return { exitCode: r.exitCode, outcome, usage: p.usage, archilMs: p.archilMs, tools: p.tools };
}
