import { readFile } from "node:fs/promises";
import { asset } from "../lib/assets.js";
import type { Disk } from "disk";
import { archil, putJson } from "../lib/archil.js";
import type { ResearchTask } from "../agents/researcher.js";
import type { Rubric } from "../verdict/verdict.js";
import { putFight } from "../registry/registry.js";

export type Plan = {
  matchup_id: string;
  open_check: Record<"a" | "b", { status: "open" | "closed" | "unknown"; url: string | null; note: string }>;
  questions: { id: string; criterion: string; question: string; why?: string }[];
  /** how much each criterion counts for this fight's focus (integers summing to 100) → the fight's Balanced card */
  weights?: Record<string, number>;
  weights_why?: string;
};

export type Matchup = { id: string; category: string; restaurant_a: string; restaurant_b: string; created_by: string; created_at: string };

export function stamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-").toLowerCase();
}

/** One Archil disk per matchup (spec §4) with its immutable inputs, written through the S3 API. */
export async function createMatchupDisk(a: string, b: string, category: string, createdBy = "cli") {
  const id = `mu-${stamp()}`;
  const { disk } = await archil().disks.create({ name: `sff-${id}` });
  const matchup: Matchup = { id, category, restaurant_a: a, restaurant_b: b, created_by: createdBy, created_at: new Date().toISOString() };
  const rubric = JSON.parse(await readFile(asset("data/rubric.json"), "utf8")) as Rubric;
  await putJson(disk, "matchup.json", matchup);
  await putJson(disk, "rubric.json", rubric);
  // Index it on the registry disk (site home page, dedup). Optional so the CLI still works without a registry.
  if (process.env.SFF_REGISTRY_DISK) await putFight({ id, disk: disk.id, a, b, category, created_at: matchup.created_at });
  return { disk, matchup, rubric };
}

/** Structural checks on planner output. Fairness (same questions both sides) is enforced by writeTasks, not trusted. */
export function checkPlan(p: Plan, rubric: Rubric, minQ: number, maxQ: number): string[] {
  const errs: string[] = [];
  const keys = new Set(rubric.criteria.map((c) => c.key));
  if (!p?.open_check?.a || !p?.open_check?.b) errs.push("open_check missing");
  const qs = Array.isArray(p?.questions) ? p.questions : [];
  if (qs.length && (qs.length < minQ || qs.length > maxQ)) errs.push(`expected ${minQ}–${maxQ} questions, got ${qs.length}`);
  for (const q of qs) {
    if (!keys.has(q.criterion)) errs.push(`${q.id}: unknown criterion ${q.criterion}`);
    if (!q.question?.includes("{restaurant}")) errs.push(`${q.id}: question lacks {restaurant} placeholder`);
  }
  return errs;
}

/** Same question set for both sides: tasks/a-00N.json and tasks/b-00N.json from each planner question. */
export async function writeTasks(disk: Disk, plan: Plan, m: Matchup, rubric: Rubric): Promise<ResearchTask[]> {
  const tasks: ResearchTask[] = [];
  plan.questions.forEach((q, n) => {
    for (const side of ["a", "b"] as const) {
      const name = side === "a" ? m.restaurant_a : m.restaurant_b;
      tasks.push({
        taskId: `${side}-${String(n + 1).padStart(3, "0")}`,
        side,
        criterion: q.criterion,
        criterionDescription: rubric.criteria.find((c) => c.key === q.criterion)?.measures ?? "",
        question: q.question.split("{restaurant}").join(name),
      });
    }
  });
  await Promise.all(
    tasks.map((t) =>
      putJson(disk, `tasks/${t.taskId}.json`, { id: t.taskId, side: t.side, question: t.question, criterion: t.criterion, created_at: new Date().toISOString() }),
    ),
  );
  return tasks;
}
