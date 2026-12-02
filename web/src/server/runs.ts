/**
 * Start a matchup from the site: spawns the M2 orchestrator (`scripts/matchup.ts`) as a detached process and returns
 * the new disk id as soon as the orchestrator has created it. Guards (spec §12): kill switch, global daily cap,
 * dedup of identical matchups. GitHub sign-in + per-user caps arrive with M7; until then runs are off unless
 * SFF_RUNS_ENABLED=1 (local dev).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { getMatchup, listMatchups } from "./matchups";

// Next runs with cwd = web/; the orchestrator lives in the repo root.
const ROOT = path.resolve(process.cwd(), "..") + "/";
const COUNTER = path.join(process.cwd(), ".data/runs.json");
const DAILY_CAP = Number(process.env.SFF_DAILY_RUN_CAP ?? "10");

export function runsEnabled() {
  return process.env.SFF_RUNS_ENABLED === "1";
}

export type StartResult = { ok: true; disk: string; existing?: boolean } | { ok: false; status: number; error: string };

export async function startMatchup(input: { a: string; b: string; category: string }): Promise<StartResult> {
  const clean = (s: string) => s.replace(/[^\p{L}\p{N} '&.,-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 60);
  // "yank sing" → "Yank Sing"; names typed with capitals elsewhere ("A16", "McDonald's") are kept as typed.
  const title = (s: string) => (s === s.toLowerCase() ? s.replace(/(^|[\s-])(\p{L})/gu, (_, sp, c) => sp + c.toUpperCase()) : s);
  const a = title(clean(input.a)), b = title(clean(input.b));
  const category = clean(input.category) || "Overall"; // optional: what the fight is about
  if (!a || !b) return { ok: false, status: 400, error: "Pick two restaurants." };
  if (a.toLowerCase() === b.toLowerCase()) return { ok: false, status: 400, error: "A restaurant can't fight itself." };
  if (!runsEnabled()) return { ok: false, status: 403, error: "New fights are paused right now — explore past fights instead." };

  // Dedup: the same pairing (either order) in the same category serves the existing fight.
  const key = (x: string, y: string) => [x.toLowerCase(), y.toLowerCase()].sort().join("|");
  const dup = (await listMatchups()).find((m) => m.status !== "failed" && m.category.toLowerCase() === category.toLowerCase() && key(m.a, m.b) === key(a, b));
  if (dup) return { ok: true, disk: dup.disk, existing: true };

  const today = new Date().toISOString().slice(0, 10);
  const counter = await readFile(COUNTER, "utf8").then((t) => JSON.parse(t) as Record<string, number>).catch(() => ({}) as Record<string, number>);
  if ((counter[today] ?? 0) >= DAILY_CAP) return { ok: false, status: 429, error: "Today's matchups are used up — explore past fights or come back tomorrow." };

  await mkdir(`${ROOT}results`, { recursive: true });
  const logPath = `${ROOT}results/web-run-${Date.now()}.log`;
  const log = await open(logPath, "w");
  const extra = (process.env.SFF_RUN_FLAGS ?? "--firewall --broker").split(/\s+/).filter(Boolean);
  const child = spawn(
    "npx",
    ["tsx", "--env-file=.env", "scripts/matchup.ts", "--a", a, "--b", b, "--category", category, ...extra],
    { cwd: ROOT, detached: true, stdio: ["ignore", log.fd, log.fd], env: { ...process.env } },
  );
  child.unref();
  await log.close();

  // The orchestrator prints "disk dsk-…" right after creating the disk (a few seconds).
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const out = await readFile(logPath, "utf8").catch(() => "");
    const m = out.match(/disk (dsk-[0-9a-f]+)/);
    if (m) {
      counter[today] = (counter[today] ?? 0) + 1;
      await writeFile(COUNTER, JSON.stringify(counter));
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

export async function startFork(disk: string, input: { from?: string; instruction?: string }): Promise<ForkResult> {
  const from = input.from === "rebuttals_done" ? "rebuttals_done" : "research_done";
  const instruction = (input.instruction ?? "").replace(/\s+/g, " ").trim();
  if (instruction.length < 8) return { ok: false, status: 400, error: "Tell the agents what to change (a sentence is plenty)." };
  if (instruction.length > 240) return { ok: false, status: 400, error: "Keep it under 240 characters." };
  if (BLOCKED.test(instruction)) return { ok: false, status: 400, error: "Keep it about the food and the place — no claims about people, health or safety." };
  if (!runsEnabled()) return { ok: false, status: 403, error: "New fights and forks are paused right now." };
  const parent = await getMatchup(disk).catch(() => null);
  if (!parent || parent.status !== "judged") return { ok: false, status: 409, error: "Only finished fights can be forked." };

  const today = new Date().toISOString().slice(0, 10);
  const counter = await readFile(COUNTER, "utf8").then((t) => JSON.parse(t) as Record<string, number>).catch(() => ({}) as Record<string, number>);
  if ((counter[today] ?? 0) >= DAILY_CAP) return { ok: false, status: 429, error: "Today's runs are used up — come back tomorrow." };

  const name = `fork-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-").toLowerCase()}`;
  await mkdir(`${ROOT}results`, { recursive: true });
  const log = await open(`${ROOT}results/web-${name}.log`, "w");
  const extra = (process.env.SFF_RUN_FLAGS ?? "--firewall --broker").split(/\s+/).filter(Boolean);
  const child = spawn("npx", ["tsx", "--env-file=.env", "scripts/fork.ts", "--disk", disk, "--from", from, "--instruction", instruction, "--name", name, ...extra], {
    cwd: ROOT,
    detached: true,
    stdio: ["ignore", log.fd, log.fd],
    env: { ...process.env },
  });
  child.unref();
  await log.close();
  counter[today] = (counter[today] ?? 0) + 1;
  await writeFile(COUNTER, JSON.stringify(counter));
  return { ok: true, name };
}
