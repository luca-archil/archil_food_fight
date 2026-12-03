/**
 * M5 — fork a judged fight ("what if…?") from the CLI; the work itself is in src/run/fork.ts (the site runs the same code).
 *
 *   npm run fork -- --disk dsk-… --from research_done|rebuttals_done --instruction "Ignore anything older than 2024"
 *                   [--name fork-…] [--firewall --broker]
 *   npm run fork -- --disk dsk-… --name fork-… --resume      re-mount the existing branch and run only what's missing
 */
import { parseArgs } from "node:util";
import { FORK_FROM, runFork, type From } from "../src/run/fork.js";

const { values: a } = parseArgs({
  options: {
    disk: { type: "string" },
    from: { type: "string", default: "research_done" },
    instruction: { type: "string" },
    name: { type: "string" },
    model: { type: "string", default: "sonnet" },
    firewall: { type: "boolean", default: false },
    broker: { type: "boolean", default: false },
    resume: { type: "boolean", default: false },
    by: { type: "string", default: "cli" },
  },
});
if (!a.disk || (!(a.resume && a.name) && (!a.instruction || !FORK_FROM.includes(a.from as From)))) {
  console.error('usage: npm run fork -- --disk dsk-… --from research_done|rebuttals_done --instruction "…"');
  console.error("       npm run fork -- --disk dsk-… --name fork-… --resume");
  process.exit(2);
}

const rec = await runFork({
  disk: a.disk, from: a.from as From, instruction: a.instruction, name: a.name,
  model: a.model, firewall: a.firewall, broker: a.broker, resume: a.resume, by: a.by,
});
process.exit(rec.status === "judged" ? 0 : 1);
