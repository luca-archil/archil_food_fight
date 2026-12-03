import { readFile } from "node:fs/promises";
import { asset } from "../lib/assets.js";
import type { Disk, Sandbox } from "disk";
import { MNT, sh } from "../lib/archil.js";
import type { EventLog } from "../lib/events.js";
import { agentEnv, uploadText } from "./sandbox.js";

export type ResearchTask = {
  taskId: string;
  /** "a" | "b" on a fight disk; "p" for profile research on a restaurant disk */
  side: string;
  /** who this task researches; defaults to the matchup side's restaurant */
  restaurant?: string;
  question: string;
  criterion: string;
  criterionDescription: string;
};

export type MatchupInfo = { restaurantA: string; restaurantB: string; category: string };

export type ResearcherOptions = {
  sb: Sandbox;
  disk: Disk;
  events: EventLog;
  agentId: string;
  task: ResearchTask;
  matchup: MatchupInfo;
  model: string;
  budgetUsd: number;
  timeoutS: number;
  maxFetches: number;
  forkInstruction?: string;
  brokerAnthropicKey?: boolean;
  /** user prompt template in prompts/ (default "researcher.user"; profile research uses "profile.user") */
  userPrompt?: string;
  /** Plumbing test without an LLM: a canned agent fetches `dryUrl` and writes one valid + one bogus claim. */
  dry?: { url: string };
};

export type AgentUsage = {
  cost_usd?: number;
  num_turns?: number;
  duration_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  web_search_requests?: number;
};

export type ResearcherResult = {
  exitCode: number;
  outcome: "done" | "failed" | "claimed_elsewhere" | "lost_lock" | "setup_error";
  usage: AgentUsage;
  archilMs: Record<string, number>;
  transcriptKey: string;
};

export function render(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

const DRY_AGENT = String.raw`
set -euo pipefail
OUT=$(sff-fetch "$SFF_DRY_URL")
FETCHED=$(printf '%s\n' "$OUT" | sed -n 's/^FETCHED_AT: //p')
TEXT=$(printf '%s\n' "$OUT" | sed '1,/^---$/d' | tr '\n' ' ' | tr -s ' ')
export FETCHED TEXT
node -e '
const fs = require("fs");
const words = process.env.TEXT.trim().split(" ").slice(0, 14).join(" ");
const claims = {
  task_id: process.env.SFF_TASK_ID, side: process.env.SFF_SIDE, restaurant: "dry-run", question: "dry run",
  criterion: "authenticity", summary: "Dry run: one claim that should validate, one that should not.",
  claims: [
    { claim: "Page text check (should be valid).", quote: words, url: process.env.SFF_DRY_URL,
      fetched_at: process.env.FETCHED, criterion: "authenticity", stance: "for", confidence: "low", source_date: null },
    { claim: "Never fetched (should be rejected as uncited).", quote: "this page was never fetched at all by the agent",
      url: "https://example.com/never-fetched", criterion: "authenticity", stance: "for", confidence: "low", source_date: null },
    { claim: "Fabricated quote (should be rejected as unverifiable).", quote: "the best burrito in the entire known universe, says everyone",
      url: process.env.SFF_DRY_URL, criterion: "authenticity", stance: "for", confidence: "low", source_date: null }
  ]
};
fs.writeFileSync(process.env.SFF_TASK_ID + ".claims.json", JSON.stringify(claims, null, 2));
fs.writeFileSync(process.env.SFF_TASK_ID + ".md", "# Dry run\n\n- " + words + "\n");
'
echo "DONE $SFF_TASK_ID 3"
`;

/** Run one research task in an agent sandbox via sff-run-task.sh, streaming events into the matchup's event log. */
export async function runResearcher(o: ResearcherOptions): Promise<ResearcherResult> {
  const { sb, events, agentId, task, matchup } = o;
  const runDir = `/opt/sff/run/${agentId}`;
  const restaurant = task.restaurant ?? (task.side === "a" ? matchup.restaurantA : matchup.restaurantB);
  const vars = {
    side: task.side,
    side_upper: task.side.toUpperCase(),
    restaurant,
    restaurant_a: matchup.restaurantA,
    restaurant_b: matchup.restaurantB,
    category: matchup.category,
    task_id: task.taskId,
    agent_id: agentId,
    question: task.question,
    criterion: task.criterion,
    criterion_description: task.criterionDescription,
    max_fetches: o.maxFetches,
    fork_instruction: o.forkInstruction ? `\nExtra instruction for this fork: **${o.forkInstruction}**\n` : "",
  };

  await sh(sb, `mkdir -p ${runDir}`);
  await uploadText(sb, `${runDir}/system.md`, render(await readFile(asset("prompts/researcher.system.md"), "utf8"), vars));
  await uploadText(sb, `${runDir}/user.md`, render(await readFile(asset(`prompts/${o.userPrompt ?? "researcher.user"}.md`), "utf8"), vars));
  if (o.dry) await uploadText(sb, `${runDir}/dry-agent.sh`, DRY_AGENT);

  const usage: AgentUsage = {};
  const archilMs: Record<string, number> = {};
  const transcript: string[] = [];
  const pendingFetch = new Map<string, string[]>(); // tool_use_id → urls (agents chain several sff-fetch per Bash call)
  let searches = 0;
  const emit = (type: Parameters<EventLog["emit"]>[0]["type"], extra: Record<string, unknown> = {}) =>
    void events.emit({ agent: agentId, role: "researcher", type, task: task.taskId, ...extra });

  const onLine = (line: string) => {
    if (line.startsWith("@@sff ")) {
      let e: Record<string, unknown>;
      try {
        e = JSON.parse(line.slice(6));
      } catch {
        return;
      }
      const { type, agent: _a, task: _t, ts: _ts, ...rest } = e as { type: string } & Record<string, unknown>;
      for (const [k, v] of Object.entries(rest)) if (k.endsWith("_ms") && typeof v === "number") archilMs[`${type}.${k}`] = v;
      emit(type as never, rest);
      return;
    }
    if (!line.trim()) return;
    transcript.push(line);
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      return; // non-JSON output (dry agent, stray prints)
    }
    if (m.type === "assistant") {
      for (const part of m.message?.content ?? []) {
        if (part.type !== "tool_use") continue;
        const cmd: string | undefined = part.input?.command;
        const urls = [...(cmd ?? "").matchAll(/sff-fetch\s+['"]?(https?:\/\/[^\s'";|&)]+)/g)].map((x) => x[1]);
        if (part.name === "Bash" && urls.length) pendingFetch.set(part.id, urls);
        if (part.name === "WebSearch") {
          searches++;
          emit("source_searched", { query: part.input?.query });
        }
      }
    } else if (m.type === "user") {
      for (const part of m.message?.content ?? []) {
        if (part.type !== "tool_result") continue;
        if (pendingFetch.has(part.tool_use_id)) {
          // Per-URL success is in fetch-log.jsonl (validated later); here we only know the Bash call's outcome.
          for (const url of pendingFetch.get(part.tool_use_id)!) emit("source_fetched", { url, call_ok: !part.is_error });
          pendingFetch.delete(part.tool_use_id);
        }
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
        // Claude Code reports server_tool_use.web_search_requests = 0 even when WebSearch ran (M1), so count tool calls.
        web_search_requests: searches,
      });
      emit("agent_usage", { ...usage, subtype: m.subtype });
    }
  };

  const r = await sh(sb, "/opt/sff/bin/sff-run-task.sh", {
    onLine,
    timeoutSeconds: o.timeoutS + 120,
    env: {
      SFF_MNT: MNT,
      SFF_SIDE: task.side,
      SFF_AGENT_ID: agentId,
      SFF_TASK_ID: task.taskId,
      SFF_MODEL: o.model,
      SFF_BUDGET_USD: String(o.budgetUsd),
      SFF_TIMEOUT_S: String(o.timeoutS),
      ...(o.dry ? { SFF_DRY: "1", SFF_DRY_URL: o.dry.url } : agentEnv({ brokerAnthropicKey: o.brokerAnthropicKey })),
    },
  });

  // Agent transcripts are private run logs (they contain fetched page text); never served on share pages.
  const transcriptKey = `log/agents/${agentId}-${task.taskId}.jsonl`;
  await o.disk.putObject(transcriptKey, transcript.join("\n") + "\n", "application/x-ndjson");
  if (r.stderr.trim()) await o.disk.putObject(`log/agents/${agentId}-${task.taskId}.stderr.txt`, r.stderr, "text/plain");

  const outcome: ResearcherResult["outcome"] =
    r.exitCode === 0 ? "done" : r.exitCode === 3 ? "claimed_elsewhere" : r.exitCode === 75 ? "lost_lock" : r.exitCode === 4 ? "failed" : "setup_error";
  return { exitCode: r.exitCode, outcome, usage, archilMs, transcriptKey };
}
