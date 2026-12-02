/** Export a judged matchup disk into the JSON the fight-replay UI consumes (claims with ids, verdict, presets).
 *  npm run export-fight -- --disk dsk-… [--out prototypes/fight-data.json] */
import { parseArgs } from "node:util";
import { writeFile } from "node:fs/promises";
import { archil, getJson } from "../src/lib/archil.js";
import type { JudgeInput, Rubric, Verdict } from "../src/verdict/verdict.js";
const { values: a } = parseArgs({ options: { disk: { type: "string" }, out: { type: "string", default: "prototypes/fight-data.json" } } });
if (!a.disk) throw new Error("--disk required");
const disk = await archil().disks.get(a.disk);
const input = (await getJson<JudgeInput>(disk, "claims/index.json"))!;
const verdict = await getJson<Verdict>(disk, "verdict.json");
const rubric = (await getJson<Rubric>(disk, "rubric.json"))!;
const claims = input.claims
  .filter((c) => c.validation === "valid")
  .map(({ id, side, task, criterion, stance, jab, claim, quote, url, source_date }) => ({ id, side, task, criterion, stance, jab, claim, quote, url, source_date: source_date ?? null }));
const out = {
  disk: disk.id,
  a: input.matchup.restaurant_a,
  b: input.matchup.restaurant_b,
  category: input.matchup.category,
  criteria: input.criteria.filter((c) => input.contested.includes(c.key)).map(({ key, name }) => ({ key, name })),
  claims,
  verdict,
  presets: rubric.presets,
};
await writeFile(a.out!, JSON.stringify(out, null, 2));
console.log(`wrote ${a.out}: ${claims.length} claims, verdict ${verdict ? "yes" : "no"}`);
