/**
 * Restaurant profiles: research once per restaurant, reuse in every fight.
 *
 * Each restaurant has its own Archil disk (`sff-r-<slug>`). A profile revision lives under `profiles/<rev>/` with the
 * same layout as a fight disk's research (tasks/, tasks/locks/, evidence/p/<agent>/), so researcher sandboxes mount
 * just that subdirectory at the usual mount path and the task runner works unchanged. Tasks are claimed with
 * `archil checkout tasks/locks/p-1NN` exactly like fight tasks — so two fights researching the same restaurant at once
 * race on the same locks and every task is still researched once.
 *
 * A fight never reads the restaurant disk from an agent: the orchestrator copies the profile's evidence onto the
 * fight disk (S3 API, task ids renamed p-1NN → <side>-1NN) and validates it there, so each fight stays frozen.
 */
import { readFile } from "node:fs/promises";
import { asset } from "../lib/assets.js";
import type { Disk } from "disk";
import { archil, getJson, putJson } from "../lib/archil.js";
import type { EventLog } from "../lib/events.js";
import type { ResearchTask } from "../agents/researcher.js";
import { getRestaurant, putRestaurant, slugify, type RestaurantEntry } from "../registry/registry.js";
import type { Rubric } from "../verdict/verdict.js";
import { stamp } from "./plan.js";

export type ProfileQuestions = { version: number; max_age_days: number; questions: { n: number; criterion: string; question: string }[] };

export async function loadProfileQuestions(): Promise<ProfileQuestions> {
  return JSON.parse(await readFile(asset("data/profile-questions.json"), "utf8"));
}

/** Registry entry + disk for a restaurant, creating both the first time it's seen. */
export async function restaurantDisk(name: string): Promise<{ entry: RestaurantEntry; disk: Disk }> {
  const slug = slugify(name);
  let entry = await getRestaurant(slug);
  if (!entry) {
    const { disk } = await archil().disks.create({ name: `sff-r-${slug}`.slice(0, 63) });
    entry = { slug, name, disk: disk.id, created_at: new Date().toISOString() };
    await putRestaurant(entry);
    return { entry, disk };
  }
  return { entry, disk: await archil().disks.get(entry.disk) };
}

export type ProfileState = "fresh" | "researching" | "stale" | "missing";

export function profileState(e: RestaurantEntry, pq: ProfileQuestions, now = Date.now()): ProfileState {
  const p = e.profile;
  if (!p) return "missing";
  if (p.questions_version !== pq.version) return "stale";
  if (p.status === "done" && p.updated_at && now - Date.parse(p.updated_at) < pq.max_age_days * 86_400_000) return "fresh";
  // Someone else's fight is researching it right now: join that revision instead of starting another.
  if (p.status === "researching" && now - Date.parse(p.started_at) < 30 * 60_000) return "researching";
  return "stale";
}

export const profileTaskId = (n: number) => `p-${n}`;

export function profileTasks(name: string, rubric: Rubric, pq: ProfileQuestions): ResearchTask[] {
  return pq.questions.map((q) => ({
    taskId: profileTaskId(q.n),
    side: "p",
    restaurant: name,
    criterion: q.criterion,
    criterionDescription: rubric.criteria.find((c) => c.key === q.criterion)?.measures ?? "",
    question: q.question.split("{restaurant}").join(name),
  }));
}

/** Start (or join) the revision to research. Writes profile.json + tasks under profiles/<rev>/ via the S3 API. */
export async function startProfile(entry: RestaurantEntry, disk: Disk, state: ProfileState, tasks: ResearchTask[], pq: ProfileQuestions, runId: string) {
  if (state === "researching") return entry.profile!.rev;
  const rev = stamp();
  const startedAt = new Date().toISOString();
  entry.profile = { rev, status: "researching", questions_version: pq.version, started_at: startedAt, run_id: runId, tasks: tasks.length };
  await putRestaurant(entry);
  await putJson(disk, `profiles/${rev}/profile.json`, { restaurant: entry.name, slug: entry.slug, rev, questions_version: pq.version, started_at: startedAt, run_id: runId });
  await Promise.all(
    tasks.map((t) => putJson(disk, `profiles/${rev}/tasks/${t.taskId}.json`, { id: t.taskId, side: "p", restaurant: entry.name, question: t.question, criterion: t.criterion, created_at: startedAt })),
  );
  return rev;
}

type TaskStatus = { status?: string };

/** Wait until no profile task is still in progress (another fight's researchers may hold some). */
export async function waitForProfile(disk: Disk, rev: string, tasks: ResearchTask[], timeoutMs = 12 * 60_000) {
  const t0 = Date.now();
  for (;;) {
    const st = await Promise.all(tasks.map((t) => getJson<TaskStatus>(disk, `profiles/${rev}/tasks/locks/${t.taskId}/status.json`).catch(() => null)));
    const busy = st.filter((s) => s?.status === "in_progress").length;
    if (!busy || Date.now() - t0 > timeoutMs) return st.filter((s) => s?.status === "done").length;
    await new Promise((r) => setTimeout(r, 5000));
  }
}

export async function finishProfile(entry: RestaurantEntry, disk: Disk, rev: string, doneTasks: number) {
  const now = new Date().toISOString();
  entry.profile = { ...entry.profile!, rev, status: "done", updated_at: now, tasks: doneTasks };
  await putRestaurant(entry);
  const meta = (await getJson<Record<string, unknown>>(disk, `profiles/${rev}/profile.json`)) ?? {};
  await putJson(disk, `profiles/${rev}/profile.json`, { ...meta, finished_at: now, tasks_done: doneTasks });
}

/**
 * Copy a profile revision onto a fight disk as one side's research: evidence/p/<agent>/p-1NN.* →
 * evidence/<side>/<agent>/<side>-1NN.*, tasks/p-1NN.json → tasks/<side>-1NN.json. Returns the (agent, task) pairs to
 * validate on the fight disk. Snapshots come along (the judge spot-checks quotes against them).
 */
export async function copyProfileToFight(src: Disk, rev: string, fight: Disk, side: "a" | "b", restaurant: string) {
  const base = `profiles/${rev}/`;
  const ren = (s: string) => s.replace(/(^|\/)p-(\d+)/g, `$1${side}-$2`);
  const objs = (await src.listObjects(base, { recursive: true })).objects.filter((o) => !o.key.endsWith("/"));
  const pairs: { agent: string; taskId: string }[] = [];
  let bytes = 0;
  for (const o of objs) {
    const rel = o.key.slice(base.length);
    let dest: string | null = null;
    if (rel.startsWith("evidence/p/")) dest = `evidence/${side}/${ren(rel.slice("evidence/p/".length))}`;
    else if (/^tasks\/p-\d+\.json$/.test(rel)) dest = ren(rel);
    if (!dest) continue; // locks, profile.json
    const body = await src.getObject(o.key);
    bytes += body.byteLength;
    if (dest.endsWith(".json") && (dest.startsWith("tasks/") || dest.endsWith(".claims.json"))) {
      const j = JSON.parse(new TextDecoder().decode(body));
      if (j.task_id) j.task_id = ren(j.task_id);
      if (j.id) j.id = ren(j.id);
      j.side = side;
      j.restaurant = restaurant;
      j.from_profile = { disk: src.id, rev };
      await putJson(fight, dest, j);
      const m = dest.match(/^evidence\/[ab]\/([^/]+)\/([ab]-\d+)\.claims\.json$/);
      if (m) pairs.push({ agent: m[1], taskId: m[2] });
    } else {
      await fight.putObject(dest, body, dest.endsWith(".jsonl") ? "application/x-ndjson" : "application/octet-stream");
    }
  }
  return { pairs, files: objs.length, bytes };
}

/** Wrap a fight's event log so profile research shows up under the fight's task ids (p-1NN → <side>-1NN). */
export function sideEvents(events: EventLog, side: "a" | "b"): EventLog {
  return {
    emit: (e: Record<string, unknown>) => events.emit({ ...e, task: typeof e.task === "string" ? e.task.replace(/^p-/, `${side}-`) : e.task } as never),
  } as unknown as EventLog;
}
