"use client";
/**
 * The run, as the disk recorded it (log/events.jsonl + the file tree). Live: follows the newest event.
 * Finished: a scrubber replays the run event by event — agents claiming tasks under Archil locks, files landing,
 * checkpoints after each round, and the in-guest Archil op timings.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { MatchupEvent, MatchupView, Side } from "@/lib/types";
import styles from "./matchup.module.css";

const PHASES = [
  { key: "plan", label: "Plan", done: "planned" },
  { key: "research", label: "Research", done: "research_done" },
  { key: "rebut", label: "Cases & rebuttals", done: "rebuttals_done" },
  { key: "judge", label: "Verdict", done: "verdict" },
] as const;

type AgentState = { id: string; side: Side | null; role: string; label: string; busy: boolean; task?: string };
type TaskState = { id: string; side: Side; state: "open" | "claimed" | "done"; by?: string };

function derive(events: MatchupEvent[], tasks: MatchupView["tasks"]) {
  const agents = new Map<string, AgentState>();
  const taskState = new Map<string, TaskState>(tasks.map((t) => [t.id, { id: t.id, side: t.side, state: "open" }]));
  const files: { key: string; side: Side | null; agent: string; ts: string }[] = [];
  const checkpoints: { name: string; ms?: number; ok: boolean; ts: string }[] = [];
  const ops: Record<string, number[]> = { checkout: [], checkin: [], sync: [], checkpoint: [], invalidate: [] };
  let fetched = 0, searched = 0, lostRaces = 0, cost = 0;
  /** per corner: was the restaurant's profile reused from its restaurant disk, or researched in this run? */
  const profiles: Partial<Record<Side, { mode: "reused" | "researching" | "researched"; rev: string; at?: string; tasks?: number }>> = {};
  const addTask = (task: string | undefined) => {
    const m = task && /^([ab])-\d+$/.exec(task);
    if (m && !taskState.has(task!)) taskState.set(task!, { id: task!, side: m[1] as Side, state: "open" });
  };

  for (const e of events) {
    const side = (/^[ab]-/.exec(e.agent)?.[0][0] as Side | undefined) ?? null;
    const set = (label: string, busy: boolean, task?: string) => {
      if (e.agent === "orchestrator") return;
      agents.set(e.agent, { id: e.agent, side, role: e.role ?? "", label, busy, task });
    };
    const n = (k: string) => (typeof e[k] === "number" ? (e[k] as number) : undefined);
    if (n("checkout_ms") !== undefined) ops.checkout.push(n("checkout_ms")!);
    if (n("checkin_ms") !== undefined) ops.checkin.push(n("checkin_ms")!);
    if (n("sync_ms") !== undefined) ops.sync.push(n("sync_ms")!);
    if (e.type === "cache_invalidated" && n("ms") !== undefined) ops.invalidate.push(n("ms")!);
    if (typeof e.cost_usd === "number" && e.type === "agent_usage") cost += e.cost_usd;
    const task = typeof e.task === "string" ? e.task : undefined;
    switch (e.type) {
      case "profile_reused":
        profiles[e.side as Side] = { mode: "reused", rev: String(e.rev), at: String(e.researched_at ?? ""), tasks: Number(e.tasks ?? 0) };
        break;
      case "profile_research_started":
        profiles[e.side as Side] = { mode: "researching", rev: String(e.rev) };
        break;
      case "profile_researched":
        profiles[e.side as Side] = { ...profiles[e.side as Side], mode: "researched", rev: String(e.rev), tasks: Number(e.tasks_done ?? 0) };
        break;
      case "task_claimed":
        addTask(task);
        set(`researching ${task}`, true, task);
        if (task && taskState.has(task)) taskState.set(task, { ...taskState.get(task)!, state: "claimed", by: e.agent });
        break;
      case "source_searched":
        searched++;
        set(`searching the web`, true, task);
        break;
      case "source_fetched":
        fetched++;
        set(`reading a source`, true, task);
        break;
      case "evidence_written":
        files.push({ key: String(e.file ?? e.path ?? ""), side, agent: e.agent, ts: e.ts });
        set(`filed ${task} evidence`, true, task);
        break;
      case "task_done":
        if (task && taskState.has(task)) taskState.set(task, { ...taskState.get(task)!, state: "done", by: e.agent });
        set("done, looking for work", false);
        break;
      case "claim_failed":
        lostRaces++;
        set(`blocked from ${task} (already taken)`, false);
        break;
      case "case_written":
      case "rebuttal_written":
        files.push({ key: String(e.path ?? ""), side, agent: e.agent, ts: e.ts });
        set(e.type === "case_written" ? "wrote the case" : "wrote the rebuttal", false);
        break;
      case "locked":
        set(`writing ${e.path}`, true);
        break;
      case "agent_exited":
        set(e.ok ? "finished" : "exited", false);
        break;
      case "verdict_written":
        files.push({ key: "verdict.json", side: null, agent: e.agent, ts: e.ts });
        set("verdict written", false);
        break;
      case "checkpoint_created":
        checkpoints.push({ name: String(e.name), ms: n("checkpoint_ms"), ok: e.ok !== false, ts: e.ts });
        if (n("checkpoint_ms") !== undefined) ops.checkpoint.push(n("checkpoint_ms")!);
        break;
      default:
        if (e.agent !== "orchestrator" && !agents.has(e.agent)) set("starting", true);
    }
  }
  const locks = [...taskState.values()].filter((t) => t.state === "claimed");
  const med = (xs: number[]) => (xs.length ? [...xs].sort((x, y) => x - y)[Math.floor(xs.length / 2)] : undefined);
  return { profiles, agents: [...agents.values()], tasks: [...taskState.values()].sort((x, y) => x.id.localeCompare(y.id)), files, checkpoints, locks, ops: Object.fromEntries(Object.entries(ops).map(([k, v]) => [k, { med: med(v), n: v.length }])), fetched, searched, lostRaces, cost };
}

function describe(e: MatchupEvent, resumed: boolean): string | null {
  const who = e.agent === "orchestrator" ? "Orchestrator" : e.agent;
  const t = e.task ? ` ${e.task}` : "";
  switch (e.type) {
    case "lock_skipped": return `${who} wrote ${e.path} without a checkout (Archil said the new file didn't exist yet)`;
    case "branch_created": return `Archil branch ${e.branch} created from checkpoint "${e.from}" in ${e.ms} ms`;
    case "branch_mounted": return `${e.sandbox} mounted the branch (${e.ms} ms)`;
    case "token_revoked": return e.revoked !== undefined ? `Single-use mount tokens revoked after the run (${e.mounts})` : `Fork's mount token revoked before any agent started (${e.mounts} mount${e.mounts === 1 ? "" : "s"} keep working)`;
    case "fork_finished": return e.flipped ? "Fork finished — the verdict flipped" : "Fork finished";
    case "run_started": return e.fork ? `What-if started: "${e.instruction}"` : resumed ? "Run resumed on the same disk — finished work is kept, only the rest re-runs" : "Run started — sandboxes spinning up with the disk mounted";
    case "planned": return `Plan ready: ${e.questions} focus question${e.questions === 1 ? "" : "s"} for this fight, same for both corners`;
    case "profile_reused": return `${e.restaurant}: profile reused from its restaurant disk (researched ${fmtDate(e.researched_at)}) — no research needed`;
    case "profile_research_started": return `${e.restaurant}: ${e.reason === "missing" ? "first fight — researching its profile" : "profile is stale — refreshing it"} on its own disk`;
    case "profile_researched": return `${e.restaurant}: profile saved (${e.tasks_done} tasks), reusable by future fights`;
    case "profile_copied": return `${e.restaurant}: ${e.tasks} profile tasks copied onto this fight's disk (${Math.round(Number(e.bytes ?? 0) / 1024)} KB)`;
    case "task_claimed": return `${who} claimed${t} (checkout ${e.checkout_ms} ms)`;
    case "claim_failed": return `${who} was blocked from${t} — another agent already holds its lock`;
    case "source_searched": return `${who} searched “${String(e.query ?? "").slice(0, 70)}”`;
    case "source_fetched": return `${who} fetched ${hostOf(String(e.url ?? ""))}${e.call_ok === false ? " (blocked or failed)" : ""}`;
    case "evidence_written": return `${who} wrote ${e.file}`;
    case "task_done": return `${who} finished${t} (checkin ${e.checkin_ms} ms)`;
    case "validated": return `Validated${t}: ${e.valid} claims kept, ${e.rejected} rejected`;
    case "checkpoint_created": return `Checkpoint “${e.name}”${e.ok === false ? " failed" : ` in ${e.checkpoint_ms} ms`}`;
    case "case_written": return `${who} wrote ${e.path}`;
    case "rebuttal_written": return `${who} wrote ${e.path}`;
    case "judge_started": return e.claims === undefined ? null : `Judge locked in with ${e.claims} claims — no web access, disk only`;
    case "verdict_written": return "Verdict written to verdict.json";
    case "run_finished": return `Run finished (${e.outcome})`;
    case "takeover": return `${who} took over ${e.path ?? ""} with a forced checkout`;
    case "agent_crashed": return `${who} crashed`;
    case "error": return `Error: ${String(e.error ?? e.message ?? "").slice(0, 90)}`;
    default: return null;
  }
}
const fmtDate = (x: unknown) => (typeof x === "string" && x ? new Date(x).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "earlier");
// research cost per profile task measured in M2 ($0.094) → what reuse saves
const PROFILE_TASK_USD = 0.094;
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

export function BehindTheFight({ view, live }: { view: MatchupView; live: boolean }) {
  const total = view.events.length;
  const [cursor, setCursor] = useState(total);
  const [playing, setPlaying] = useState(false);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current) setCursor(total);
  }, [total]);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      setCursor((c) => {
        if (c >= total) {
          setPlaying(false);
          return total;
        }
        return c + 1;
      });
    }, 70);
    return () => clearInterval(id);
  }, [playing, total]);

  const shown = useMemo(() => view.events.slice(0, cursor), [view.events, cursor]);
  const s = useMemo(() => derive(shown, view.tasks), [shown, view.tasks]);
  const doneCps = new Set(s.checkpoints.filter((c) => c.ok).map((c) => c.name.replace(/-\d{8}-\d{6}$/, "")));
  const activePhase = PHASES.findIndex((p) => !doneCps.has(p.done));
  const feed = shown.map((e, i) => ({ e, text: describe(e, e.type === "run_started" && shown.slice(0, i).some((x) => x.type === "run_started")) })).filter((x) => x.text).slice(-9).reverse();
  const t0 = view.events[0] ? Date.parse(view.events[0].ts) : 0;
  const at = shown.at(-1) ? (Date.parse(shown.at(-1)!.ts) - t0) / 1000 : 0;

  return (
    <div className={styles.behind}>
      {!live && total > 0 && (
        <div className={styles.scrub}>
          <button
            className={styles.ghostBtn}
            onClick={() => {
              follow.current = false;
              if (cursor >= total) setCursor(0);
              setPlaying((p) => !p);
            }}
            aria-label={playing ? "Pause replay" : "Replay the run"}
          >
            {playing ? "Pause" : cursor >= total ? "Replay the run" : "Play"}
          </button>
          <input
            type="range"
            min={0}
            max={total}
            value={cursor}
            onChange={(e) => {
              follow.current = false;
              setPlaying(false);
              setCursor(Number(e.target.value));
            }}
            aria-label="Run timeline"
            aria-valuetext={`${Math.round(at)} seconds into the run`}
          />
          <span className="mono muted">
            {Math.floor(at / 60)}:{String(Math.round(at % 60)).padStart(2, "0")}
          </span>
        </div>
      )}

      <ol className={styles.phases} aria-label="Rounds">
        {PHASES.map((p, i) => {
          const cp = s.checkpoints.find((c) => c.name.startsWith(p.done));
          const state = doneCps.has(p.done) ? "done" : i === activePhase && (live || cursor < total) ? "now" : i === activePhase ? "now" : "todo";
          return (
            <li key={p.key} className={`${styles.phase} ${styles[`phase_${state}`]}`}>
              <span className={styles.phaseDot} aria-hidden />
              <span className={styles.phaseLabel}>{p.label}</span>
              <span className={styles.phaseCp}>{cp ? `checkpoint · ${cp.ms ?? "?"} ms` : state === "now" ? "in progress" : ""}</span>
            </li>
          );
        })}
      </ol>

      <div className={styles.stats}>
        {[
          ["Checkpoints", s.checkpoints.filter((c) => c.ok).length],
          ["Locks held", s.locks.length],
          ["Sources read", s.fetched],
          ["Clashes blocked", s.lostRaces, "Two agents went for the same task at once; the Archil lock (checkout) let only one through, so no work was duplicated or overwritten."],
          ["Checkout", s.ops.checkout.med !== undefined ? `${s.ops.checkout.med} ms` : "–"],
          ["Checkin", s.ops.checkin.med !== undefined ? `${s.ops.checkin.med} ms` : "–"],
          ["Sync", s.ops.sync.med !== undefined ? `${s.ops.sync.med} ms` : "–"],
          ["Agent spend", s.cost ? `$${s.cost.toFixed(2)}` : "–"],
        ].map(([k, val, hint]) => (
          <div key={k as string} className={styles.stat} title={hint as string | undefined}>
            <span>{k}</span>
            <b>{val}</b>
          </div>
        ))}
      </div>

      <details className={styles.fold} open={live}>
        <summary>Agents, tasks and files</summary>
      <div className={styles.columns}>
        {(["a", "b"] as const).map((side) => (
          <section key={side} className={`${styles.column} ${side === "a" ? styles.colA : styles.colB}`} aria-label={`${view[side]} corner`}>
            <h3 className="display">{view[side]}</h3>
            {s.profiles[side] && (
              <p className={`${styles.profileLine} ${s.profiles[side]!.mode === "reused" ? styles.profileReused : ""}`}>
                {s.profiles[side]!.mode === "reused"
                  ? `Research reused from ${fmtDate(s.profiles[side]!.at)} · saved ~$${((s.profiles[side]!.tasks || 6) * PROFILE_TASK_USD).toFixed(2)}`
                  : s.profiles[side]!.mode === "researching"
                    ? "Researching its profile now — saved for future fights"
                    : `Profile researched now (${s.profiles[side]!.tasks} tasks) — saved for future fights`}
              </p>
            )}
            <div className={styles.agents}>
              {s.agents
                .filter((a) => a.side === side)
                .sort((x, y) => x.id.localeCompare(y.id))
                .map((a) => (
                  <span key={a.id} className={`${styles.agent} ${a.busy ? styles.agentBusy : ""}`}>
                    <i aria-hidden /> <b>{a.id}</b> {a.label}
                  </span>
                ))}
            </div>
            <ul className={styles.taskList}>
              {s.tasks
                .filter((t) => t.side === side)
                .map((t) => {
                  const q = view.tasks.find((x) => x.id === t.id);
                  return (
                    <li key={t.id} className={styles[`task_${t.state}`]} title={q?.question}>
                      <span className="mono">{t.id}</span>
                      <span className={styles.taskQ}>
                        {q?.criterion ?? ""}
                        {/^[ab]-1\d\d$/.test(t.id) && <em className={styles.profileTag}> profile</em>}
                      </span>
                      <span className={styles.taskState}>{t.state === "claimed" ? `locked · ${t.by}` : t.state === "done" ? `done · ${t.by}` : "open"}</span>
                    </li>
                  );
                })}
            </ul>
            <ul className={styles.files} aria-label="Files written">
              {s.files
                .filter((f) => f.side === side)
                .map((f) => (
                  <li key={f.key + f.ts} className="mono">
                    {f.key}
                  </li>
                ))}
            </ul>
          </section>
        ))}
      </div>
      </details>

      <details className={styles.fold} open={live}>
        <summary>Event log</summary>
      <section className={styles.feed} aria-label="Event log" aria-live={live ? "polite" : undefined}>
        <ol>
          {feed.map(({ e, text }, i) => (
            <li key={`${e.ts}-${i}`}>
              <span className="mono muted">{Math.max(0, Math.round((Date.parse(e.ts) - t0) / 1000))}s</span> {text}
            </li>
          ))}
          {!feed.length && <li className="muted">Waiting for the first event…</li>}
        </ol>
      </section>
      </details>
        <p className={styles.diskNote}>
          Read from <span className="mono">log/events.jsonl</span> on Archil disk <span className="mono">{view.disk}</span>. Every agent mounts this
          disk from its own sandbox; tasks are claimed with <span className="mono">archil checkout</span>, so a clash costs ~5 ms. Want
          agents like these on your own disks?{" "}
          <a href="https://disk.new" target="_blank" rel="noopener noreferrer" className={styles.src}>
            Start at disk.new
          </a>
          .
        </p>
    </div>
  );
}
