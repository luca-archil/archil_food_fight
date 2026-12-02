import type { Disk } from "disk";

/** Spec §9 event types. */
export type EventType =
  | "run_started"
  // forks (what-if runs on an Archil branch)
  | "branch_created"
  | "branch_mounted"
  | "token_revoked"
  | "fork_finished"
  // restaurant profiles (research once per restaurant, reused across fights)
  | "profile_reused"
  | "profile_research_started"
  | "profile_researched"
  | "profile_copied"
  | "planned"
  | "task_claimed"
  | "task_done"
  | "evidence_written"
  | "source_fetched"
  | "case_written"
  | "rebuttal_written"
  | "checkpoint_created"
  | "judge_started"
  | "verdict_written"
  | "agent_crashed"
  | "takeover"
  | "fork_created"
  | "run_finished"
  | "error"
  // extra, finer-grained events
  | "sandbox_ready"
  | "source_searched"
  | "evidence_locked"
  | "claim_failed"
  | "task_skipped"
  | "agent_exited"
  | "agent_usage"
  | "lost_lock"
  | "synced"
  | "validated";

export type SffEvent = {
  ts?: string;
  run_id?: string;
  agent: string;
  role: "orchestrator" | "planner" | "researcher" | "lead" | "judge";
  type: EventType;
  [k: string]: unknown;
};

export const EVENTS_KEY = "log/events.jsonl";

/**
 * Append-only event log on the matchup disk (/log/events.jsonl), written by the orchestrator through the S3 API's
 * append. Appends are serialized through one promise chain so lines stay in order. appendObject isn't auto-retried
 * by the SDK (non-idempotent), so a failed append is reported to stderr and the run continues.
 */
export class EventLog {
  private chain: Promise<void> = Promise.resolve();
  constructor(
    private readonly disk: Disk,
    readonly runId: string,
    private readonly echo = true,
    private readonly key = EVENTS_KEY,
  ) {}

  emit(e: SffEvent): Promise<void> {
    const line = { ts: new Date().toISOString(), run_id: this.runId, ...e };
    if (this.echo) console.log(`  · ${line.type.padEnd(16)} ${line.agent}${fmtExtra(line)}`);
    this.chain = this.chain
      .then(() => appendWithRetry(this.disk, this.key, JSON.stringify(line) + "\n"))
      .then(
        () => undefined,
        (err) => console.error(`  ! event append failed (${line.type}): ${err}`),
      );
    return this.chain;
  }

  flush(): Promise<void> {
    return this.chain;
  }
}

function fmtExtra(e: Record<string, unknown>): string {
  const skip = new Set(["ts", "run_id", "agent", "role", "type"]);
  const parts = Object.entries(e)
    .filter(([k, v]) => !skip.has(k) && v !== undefined)
    .map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`);
  const s = parts.join(" ");
  return s ? `  ${s.length > 140 ? s.slice(0, 140) + "…" : s}` : "";
}

/**
 * appendObject isn't auto-retried by the SDK. Two writers racing to create the key get
 * 409 OperationAborted ("created by another writer while this append was in progress. Retry the append.") —
 * safe to retry because the append didn't happen (M1 prototype data run).
 */
async function appendWithRetry(disk: Disk, key: string, body: string, tries = 5): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await disk.appendObject(key, body, "application/x-ndjson");
      return;
    } catch (e) {
      const status = (e as { status?: number }).status;
      // 409 = lost a create race; 503 SlowDown = throttled. Neither appended anything, so retrying is safe.
      if ((status !== 409 && status !== 503) || i >= tries - 1) throw e;
      await new Promise((r) => setTimeout(r, 50 * 2 ** i + Math.random() * 50));
    }
  }
}
