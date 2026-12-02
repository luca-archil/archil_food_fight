/**
 * Plumbing test for restaurant profiles with the dry (no-LLM) researcher — costs a few cents of sandbox time.
 *   1. Two "fights" research one test restaurant's profile at the same moment (2 researchers each, mounting only
 *      profiles/<rev>/ of the restaurant disk). Every task must be done exactly once (Archil locks dedupe).
 *   2. Copy the profile onto a scratch fight disk and validate: 1 valid + 2 rejected claims per task.
 *   3. A second fight sees the profile as fresh and reuses it (no research), copying onto its own scratch disk.
 * Cleans up: scratch disks, the test restaurant disk and its registry entry.
 *   npm run profile-test [-- --keep]
 */
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import type { Disk, Sandbox } from "disk";
import { archil, getJson, putJson } from "../src/lib/archil.js";
import { EventLog } from "../src/lib/events.js";
import { createAgentSandbox, destroySandbox } from "../src/agents/sandbox.js";
import { runResearcher } from "../src/agents/researcher.js";
import { mergeSourceIndex, validateTask } from "../src/research/validate.js";
import { copyProfileToFight, finishProfile, loadProfileQuestions, profileState, profileTasks, restaurantDisk, startProfile, waitForProfile } from "../src/matchup/profile.js";
import { registryDisk, getRestaurant } from "../src/registry/registry.js";
import { stamp } from "../src/matchup/plan.js";
import type { Rubric } from "../src/verdict/verdict.js";

const { values: a } = parseArgs({ options: { keep: { type: "boolean", default: false } } });
const NAME = "SFF Test Kitchen";
const DRY_URL = "https://en.wikipedia.org/wiki/Burrito";
const runId = `pt-${stamp()}`;
const rubric = JSON.parse(await readFile("data/rubric.json", "utf8")) as Rubric;
const pq = await loadProfileQuestions();
const minfo = { restaurantA: NAME, restaurantB: "Opponent", category: "Overall" };
const made: Disk[] = [];
const sandboxes: Sandbox[] = [];
const ok = (cond: boolean, msg: string) => console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);

async function scratchFight(label: string) {
  const { disk } = await archil().disks.create({ name: `sff-pt-${label}-${Date.now().toString(36)}` });
  made.push(disk);
  await putJson(disk, "matchup.json", { id: `pt-${label}`, category: "Overall", restaurant_a: NAME, restaurant_b: "Opponent", created_at: new Date().toISOString() });
  return disk;
}

try {
  const t0 = performance.now();
  const { entry, disk: rdisk } = await restaurantDisk(NAME);
  made.push(rdisk);
  console.log(`restaurant disk ${rdisk.id} (${entry.slug}), state: ${profileState(entry, pq)}`);
  const tasks = profileTasks(NAME, rubric, pq);
  const rev = await startProfile(entry, rdisk, profileState(entry, pq), tasks, pq, runId);
  const joinState = profileState((await getRestaurant(entry.slug))!, pq);
  ok(joinState === "researching", `a second fight arriving now would join rev ${rev} (state: ${joinState})`);

  // 1. two fights' researchers race on the same revision
  const fightX = await scratchFight("x");
  const evX = new EventLog(fightX, runId, false);
  const agents = ["x-p1", "x-p2", "y-p1", "y-p2"];
  const sbs = await Promise.all(agents.map((id) => createAgentSandbox({ disk: rdisk, agentId: id, runId, useTemplate: true, subdirectory: `profiles/${rev}` })));
  sandboxes.push(...sbs);
  const ls = await sbs[0].exec(`bash -c 'ls /mnt/archil/matchup; ls /mnt/archil/matchup/tasks | head -3'`);
  ok(ls.stdout.includes("profile.json") && ls.stdout.includes("p-101.json"), `subdirectory mount shows only profiles/${rev}/ (${ls.stdout.trim().split("\n").join(" ")})`);
  const outcome: Record<string, string[]> = {};
  await Promise.all(
    agents.map(async (agentId, k) => {
      const order = [...tasks.slice(k % tasks.length), ...tasks.slice(0, k % tasks.length)];
      for (const task of order) {
        const r = await runResearcher({ sb: sbs[k], disk: rdisk, events: evX, agentId, task, matchup: minfo, userPrompt: "profile.user", model: "sonnet", budgetUsd: 0.1, timeoutS: 120, maxFetches: 2, dry: { url: DRY_URL } });
        (outcome[task.taskId] ??= []).push(`${agentId}:${r.outcome}`);
      }
    }),
  );
  const doneBy = Object.fromEntries(Object.entries(outcome).map(([t, o]) => [t, o.filter((x) => x.endsWith(":done"))]));
  console.log(Object.entries(doneBy).map(([t, d]) => `${t}=${d.join(",")}`).join("  "));
  ok(Object.values(doneBy).every((d) => d.length === 1), "every profile task done exactly once across both fights");
  const done = await waitForProfile(rdisk, rev, tasks, 60_000);
  await finishProfile(entry, rdisk, rev, done);
  ok(done === tasks.length, `${done}/${tasks.length} tasks done, profile marked done`);

  // 2. copy + validate on fight X
  const c = await copyProfileToFight(rdisk, rev, fightX, "a", NAME);
  let valid = 0, rejected = 0;
  for (const p of c.pairs) {
    const v = await validateTask(fightX, "a", p.agent, p.taskId);
    await mergeSourceIndex(fightX, v);
    valid += v.valid.length;
    rejected += v.rejected.length;
  }
  ok(c.pairs.length === tasks.length && c.pairs.every((p) => /^a-1\d\d$/.test(p.taskId)), `copied ${c.pairs.length} tasks as a-1NN (${c.files} files, ${(c.bytes / 1024).toFixed(0)} KB)`);
  ok(valid === tasks.length && rejected === tasks.length * 2, `validated on the fight disk: ${valid} valid, ${rejected} rejected`);
  const t101 = await getJson<{ id: string; side: string }>(fightX, "tasks/a-101.json");
  ok(t101?.id === "a-101" && t101.side === "a", "task file renamed and rewritten (tasks/a-101.json)");

  // 3. a later fight reuses it
  const later = (await getRestaurant(entry.slug))!;
  ok(profileState(later, pq) === "fresh", `later fight sees the profile as fresh (rev ${later.profile?.rev})`);
  const fightZ = await scratchFight("z");
  const t1 = performance.now();
  const c2 = await copyProfileToFight(rdisk, later.profile!.rev, fightZ, "b", NAME);
  for (const p of c2.pairs) await mergeSourceIndex(fightZ, await validateTask(fightZ, "b", p.agent, p.taskId));
  ok(c2.pairs.every((p) => /^b-1\d\d$/.test(p.taskId)), `reused on side b in ${((performance.now() - t1) / 1000).toFixed(1)} s (no research)`);
  console.log(`total ${((performance.now() - t0) / 1000).toFixed(0)} s`);
} finally {
  await Promise.all(sandboxes.map((s) => destroySandbox(s)));
  if (!a.keep) {
    for (const d of made) await d.delete().catch((e: unknown) => console.log(`could not delete ${d.id}: ${e}`));
    await (await registryDisk()).deleteObject("restaurants/sff-test-kitchen.json").catch(() => {});
    console.log(`cleaned up ${made.length} disks + registry entry`);
  }
}
