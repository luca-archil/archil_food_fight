/**
 * Registry disk admin.
 *   npm run registry -- --init                 create sff-registry (once) and print the id for .env
 *   npm run registry -- --add-fight dsk-…      register an existing fight disk (reads its matchup.json)
 *   npm run registry -- --list                 fights and restaurants
 */
import { parseArgs } from "node:util";
import { archil, getJson } from "../src/lib/archil.js";
import { ensureRegistry, listFights, listRestaurants, putFight } from "../src/registry/registry.js";
import type { Matchup } from "../src/matchup/plan.js";

const { values: a } = parseArgs({ options: { init: { type: "boolean" }, "add-fight": { type: "string", multiple: true }, featured: { type: "boolean" }, list: { type: "boolean" } } });

if (a.init) {
  const id = await ensureRegistry();
  console.log(process.env.SFF_REGISTRY_DISK ? `registry already set: ${id}` : `created sff-registry: ${id}\nadd to .env:  SFF_REGISTRY_DISK=${id}`);
}
for (const id of a["add-fight"] ?? []) {
  const disk = await archil().disks.get(id);
  const m = (await getJson<Matchup>(disk, "matchup.json"))!;
  await putFight({ id: m.id, disk: id, a: m.restaurant_a, b: m.restaurant_b, category: m.category, created_at: m.created_at, ...(a.featured ? { featured: true } : {}) });
  console.log(`registered ${m.id}: ${m.restaurant_a} vs ${m.restaurant_b} (${id})`);
}
if (a.list) {
  for (const f of await listFights()) console.log(`fight  ${f.id}  ${f.disk}  ${f.a} vs ${f.b} — ${f.category}${f.featured ? "  ★" : ""}`);
  for (const r of await listRestaurants()) console.log(`rest.  ${r.slug}  ${r.disk}  profile: ${r.profile ? `${r.profile.rev} ${r.profile.status}` : "none"}`);
}
