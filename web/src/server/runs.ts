/**
 * Start a fight or a what-if from the site. The orchestrator (src/run/matchup.ts / src/run/fork.ts, shared with the
 * CLI) runs in this server process, kept alive past the response with `after()`: serverless hosts stop detached
 * processes when the request ends. The routes that call this set `maxDuration` to cover a whole run.
 * Guards (spec §12): signed-in user, kill switch (SFF_RUNS_ENABLED), per-user and global daily caps
 * (counted on the registry disk), dedup of identical fights, light moderation of what-if instructions.
 */
import { after } from "next/server";
import { getMatchup, listMatchups } from "./matchups";
import { overLimit, rateLimit, recordUsage } from "./limits";
import type { User } from "./auth";
import { runMatchup } from "../../../src/run/matchup.js";
import { runFork } from "../../../src/run/fork.js";
import { stamp } from "../../../src/matchup/plan.js";
import { checkSfRestaurants, sfProblem, type PlaceCheck } from "../../../src/lib/sf-check.js";
import { getCachedPlace, putCachedPlace } from "../../../src/registry/registry.js";

export function runsEnabled() {
  return process.env.SFF_RUNS_ENABLED === "1";
}

/** SFF_RUN_FLAGS: the CLI flags the site runs with (default "--firewall --broker"; "--cheap" = 1 researcher per side). */
function runFlags() {
  const f = new Set((process.env.SFF_RUN_FLAGS ?? "--firewall --broker").split(/\s+/).filter(Boolean));
  return { firewall: f.has("--firewall"), broker: f.has("--broker"), cheap: f.has("--cheap") };
}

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

  // Both places must be in the city of San Francisco: checked before anything is created or counted. If the check
  // itself fails (API trouble), let the fight through: the planner also stops fights for places that aren't in SF.
  const checks = await checkPlaces(user.login, [a, b]);
  if ("error" in checks) return { ok: false, status: 429, error: checks.error };
  const problem = checks.places?.map(sfProblem).find(Boolean);
  if (problem) return { ok: false, status: 422, error: problem };

  // The run keeps going after the response; the visitor is sent to the fight's page as soon as its disk exists.
  let onDisk!: (id: string) => void;
  const diskId = new Promise<string>((r) => (onDisk = r));
  const run = runMatchup({ a, b, category, createdBy: user.login, ...runFlags(), onDisk }).catch((e) => ({ ok: false as const, outcome: "failed" as const, error: String(e), diskId: undefined, summary: {} }));
  after(() => run.then((r) => console.log(`[fight] ${a} vs ${b}: ${r.outcome}${r.error ? ` (${r.error})` : ""}`, JSON.stringify(r.summary))));
  const first = await Promise.race([diskId, run.then(() => null), new Promise<null>((r) => setTimeout(() => r(null), 30_000))]);
  if (first) {
    await recordUsage(user.login, { kind: "fight", id: first, disk: first, detail: `${a} vs ${b} — ${category}` });
    return { ok: true, disk: first };
  }
  return { ok: false, status: 500, error: "The fight couldn't start. Try again in a minute." };
}

/** SF check with a per-name cache on the registry disk (a repeat name is free) and a per-person rate limit. */
async function checkPlaces(login: string, names: string[]): Promise<{ places: PlaceCheck[] | null } | { error: string }> {
  const cached = await Promise.all(names.map((n) => getCachedPlace(n).catch(() => null)));
  const todo = names.filter((_, i) => !cached[i]);
  if (!todo.length) return { places: cached as PlaceCheck[] };
  // Each lookup costs real money (web search + model): at most 2 a minute per person.
  if (!rateLimit(`sfcheck:${login}`, 2)) return { error: "Give it a minute before trying another pair." };
  const fresh = await checkSfRestaurants(todo).catch((e) => {
    console.error(`[sf-check] failed for ${todo.join(" / ")}; the planner will check instead: ${e}`);
    return null;
  });
  if (!fresh) return { places: null };
  await Promise.all(fresh.map((p) => putCachedPlace(p).catch(() => {})));
  return { places: names.map((n, i) => cached[i] ?? fresh[todo.indexOf(n)]) };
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

  const name = `fork-${stamp()}`;
  const run = runFork({ disk, from, instruction, name, by: user.login, ...runFlags() }).catch((e) => ({ status: "failed", error: String(e) }));
  after(() => run.then((r) => console.log(`[what-if] ${name} on ${disk}: ${r.status}${r.error ? ` (${r.error})` : ""}`)));
  await recordUsage(user.login, { kind: "fork", id: name, disk, detail: instruction });
  return { ok: true, name };
}
