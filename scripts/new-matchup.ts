/** Create a matchup disk with matchup.json + rubric.json (spec §4). Prints the disk id.
 *  npm run new-matchup -- --a "La Taqueria" --b "El Farolito" --category "Mission burrito" */
import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { archil, putJson } from "../src/lib/archil.js";
const { values: v } = parseArgs({ options: { a: { type: "string" }, b: { type: "string" }, category: { type: "string" } } });
if (!v.a || !v.b || !v.category) throw new Error('usage: --a "…" --b "…" --category "…"');
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-").toLowerCase();
const id = `mu-${stamp}`;
const { disk } = await archil().disks.create({ name: `sff-${id}` });
await putJson(disk, "matchup.json", { id, category: v.category, restaurant_a: v.a, restaurant_b: v.b, created_by: "cli", created_at: new Date().toISOString() });
await putJson(disk, "rubric.json", JSON.parse(await readFile("data/rubric.json", "utf8")));
console.log(disk.id);
