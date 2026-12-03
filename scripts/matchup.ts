/**
 * M2 — a full matchup from the CLI (spec §11); the work itself is in src/run/matchup.ts (the site runs the same code).
 *
 *   npm run matchup -- --a "La Taqueria" --b "El Farolito" --category "Mission burrito" --firewall --broker
 *
 * Resume a run that failed late: --disk dsk-… --from research|leads|judge (reuses the disk's plan/tasks/claims).
 *
 * Flags: --researchers 3 (per side) · --cheap (1 per side) · --questions-min 1 --questions-max 2 · --model sonnet
 *        --judge-model sonnet · --keep (leave sandboxes running) · --no-template
 */
import { parseArgs } from "node:util";
import { MATCHUP_STAGES, runMatchup, type MatchupStage } from "../src/run/matchup.js";

const { values: a } = parseArgs({
  options: {
    a: { type: "string" },
    b: { type: "string" },
    category: { type: "string" },
    researchers: { type: "string", default: "3" },
    cheap: { type: "boolean", default: false },
    "questions-min": { type: "string", default: "1" },
    "questions-max": { type: "string", default: "2" },
    model: { type: "string", default: "sonnet" },
    "judge-model": { type: "string", default: "sonnet" },
    firewall: { type: "boolean", default: false },
    broker: { type: "boolean", default: false },
    "no-template": { type: "boolean", default: false },
    keep: { type: "boolean", default: false },
    disk: { type: "string" },
    from: { type: "string", default: "plan" },
    "created-by": { type: "string", default: "cli" },
  },
});
if (!MATCHUP_STAGES.includes(a.from as MatchupStage) || (a.from !== "plan" && !a.disk) || (!a.disk && (!a.a || !a.b || !a.category))) {
  console.error('usage: npm run matchup -- --a "…" --b "…" --category "…" [--firewall --broker] [--cheap]');
  console.error(`       npm run matchup -- --disk dsk-… --from ${MATCHUP_STAGES.slice(1).join("|")}`);
  process.exit(2);
}

const r = await runMatchup({
  a: a.a, b: a.b, category: a.category,
  researchers: Math.max(1, Math.min(3, Number(a.researchers))), cheap: a.cheap,
  questionsMin: Number(a["questions-min"]), questionsMax: Number(a["questions-max"]),
  model: a.model, judgeModel: a["judge-model"], firewall: a.firewall, broker: a.broker,
  noTemplate: a["no-template"], keep: a.keep, disk: a.disk, from: a.from as MatchupStage, createdBy: a["created-by"],
  resultsDir: "results",
});
process.exit(r.ok ? 0 : 1);
