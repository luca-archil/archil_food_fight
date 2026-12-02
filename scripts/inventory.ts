/** List this API key's sandboxes and disks (which account/plan a key belongs to isn't otherwise visible). */
import { archil, REGION } from "../src/lib/archil.js";
const c = archil();
console.log(`region ${REGION}`);
for (const s of await c.sandboxes.list()) console.log(`sandbox  ${s.name.padEnd(48)} ${s.status}`);
for (const d of await c.disks.list()) console.log(`disk     ${d.id}  ${(d as unknown as { name?: string }).name ?? ""}`);
