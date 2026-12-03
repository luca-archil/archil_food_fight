/**
 * Start a fight or a what-if from the site: spawns the orchestrator (`scripts/matchup.ts` / `scripts/fork.ts`) as a
 * detached process. Guards (spec §12): signed-in user, kill switch (SFF_RUNS_ENABLED), per-user and global daily caps
 * (counted on the registry disk), dedup of identical fights, light moderation of what-if instructions.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { mkdir, open, readFile } from "node:fs/promises";
import { getMatchup, listMatchups } from "./matchups";
import { overLimit, recordUsage } from "./limits";
import type { User } from "./auth";

// Next runs with cwd = web/; the orchestrator lives in the repo root.
const ROOT = path.resolve(process.cwd(), "..") + "/";

export function runsEnabled() {
  return process.env.SFF_RUNS_ENABLED === "1";
}

const flags = () => (process.env.SFF_RUN_FLAGS ?? "--firewall --broker").split(/\s+/).filter(Boolean);

export type StartResult = { ok: true; disk: string; existing?: boolean } | { ok: false; status: number; error: string };

export async function startMatchup(user: User | null, input: { a: string; b: string; category: string }): Promise<StartResult> {
  if (!user) return { ok: false, status: 401, error: "Sign in to start a fight." };
  const clean = (s: string) => s.replace(/[^\p{L}\p{N} '&.,-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60);
  // "yank sing" → "Yank Sing"; names typed with capitals elsewhere ("A16", "McDonald's") are kept as typed.
  const title = (s: string) => (s === s.toLowerCase() ? s.replace(/(^|[\s-])(\p{L})/gu, (_, sp, c) => sp + c.toUpperCase()) : s);
  const a = title(clean(input.a)), b = title(clean(input.b));
  const category = clean(input.category).replace(/[.,!\s]+$/, "") || "Overall"; // optional: what the fight is about
  if (!a || !b) return { ok: false, status: 400, error: "Pick two restaurants." };
  if (a.toLowerCase() === b.toLowerCase()) return { ok: false, status: 400, error: "A restaurant can't fight itself." };
  if (!runsEnabled()) return { ok: false, status: 403, error: "New fights are paused right now — explore past fights instead." };

  // Dedup: the same pairing (either order) with the same focus serves the existing fight — and costs nothing.
  const key = (x: string, y: string) => [x.toLowerCase(), y.toLowerCase()].sort().join("|");
  const dup = (await listMatchups()).find((m) => m.status !== "failed" && m.category.toLowerCase() === category.toLowerCase() && key(m.a, m.b) === key(a, b));
  if (dup) return { ok: true, disk: dup.disk, existing: true };

  const limited = await overLimit(user.login);
  if (limited) return { ok: false, status: 429, error: limited };

  await mkdir(`${ROOT}results`, { recursive: true });
  const logPath = `${ROOT}results/web-run-${Date.now()}.log`;
  const log = await open(logPath, "w");
  const child = spawn("npx", ["tsx", "--env-file-if-exists=.env", "scripts/matchup.ts", "--a", a, "--b", b, "--category", category, "--created-by", user.login, ...flags()], {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", log.fd, log.fd],
    env: { ...process.env },
  });
  child.unref();
  await log.close();

  // The orchestrator prints "disk dsk-…" right after creating the disk (a few seconds).
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const out = await readFile(logPath, "utf8").catch(() => "");
    const m = out.match(/disk (dsk-[0-9a-f]+)/);
    if (m) {
      await recordUsage(user.login, { kind: "fight", id: m[1], disk: m[1], detail: `${a} vs ${b} — ${category}` });
      return { ok: true, disk: m[1] };
    }
    if (child.exitCode !== null) break;
  }
  return { ok: false, status: 500, error: "The orchestrator didn't start. Check the run log on the server." };
}

// ---- forks ----

/** Fork instructions are free text shown publicly: keep them short and on-topic (spec §13 moderation, lightweight). */
const BLOCKED = /\b(kill|die|hate|racis|sexis|slur|rat(s)? in|cockroach|food poisoning|health code|lawsuit|scam|fraud|owner is|chef is|staff (is|are))\b/i;

export type ForkResult = { ok: true; name: string } | { ok: false; status: number; error: string };

export async function startFork(user: User | null, disk: string, input: { from?: string; instruction?: string }): Promise<ForkResult> {
  if (!user) return { ok: false, status: 401, error: "Sign in to run a what-if." };
  const from = input.from === "rebuttals_done" ? "rebuttals_done" : "research_done";
  const instruction = (input.instruction ?? "").replace(/\s+/g, " ").trim();
  if (instruction.length < 8) return { ok: false, status: 400, error: "Tell the agents what to change (a sentence is plenty)." };
  if (instruction.length > 240) return { ok: false, status: 400, error: "Keep it under 240 characters." };
  if (BLOCKED.test(instruction)) return { ok: false, status: 400, error: "Keep it about the food and the place — no claims about people, health or safety." };
  if (!runsEnabled()) return { ok: false, status: 403, error: "New fights and forks are paused right now." };
  const parent = await getMatchup(disk).catch(() => null);
  if (!parent || parent.status !== "judged") return { ok: false, status: 409, error: "Only finished fights can be forked." };
  const limited = await overLimit(user.login);
  if (limited) return { ok: false, status: 429, error: limited };

  const name = `fork-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-").toLowerCase()}`;
  await mkdir(`${ROOT}results`, { recursive: true });
  const log = await open(`${ROOT}results/web-${name}.log`, "w");
  const child = spawn("npx", ["tsx", "--env-file-if-exists=.env", "scripts/fork.ts", "--disk", disk, "--from", from, "--instruction", instruction, "--name", name, "--by", user.login, ...flags()], {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", log.fd, log.fd],
    env: { ...process.env },
  });
  child.unref();
  await log.close();
  await recordUsage(user.login, { kind: "fork", id: name, disk, detail: instruction });
  return { ok: true, name };
}
