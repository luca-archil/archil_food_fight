import { readFileSync } from "node:fs";
globalThis.self = globalThis; globalThis.window = globalThis;
globalThis.document = { createElementNS: () => ({ style: {}, addEventListener(){}, }) , createElement: () => ({ style: {}, getContext: () => null }) };
const { FBXLoader } = await import("three/examples/jsm/loaders/FBXLoader.js");
for (const f of process.argv.slice(2)) {
  const buf = readFileSync(f);
  let obj;
  try { obj = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), ""); } catch (e) { console.log(f, "ERR", e.message); continue; }
  let meshes = [], bones = 0, mats = new Set();
  obj.traverse(o => { if (o.isMesh) { meshes.push(`${o.name}(${o.geometry.attributes.position.count}v${o.isSkinnedMesh ? ",skinned" : ""})`); [].concat(o.material).forEach(m => mats.add(`${m.name}${m.map ? "+map" : ""}`)); } if (o.isBone) bones++; });
  console.log(`== ${f}\n  meshes: ${meshes.join(", ") || "none"}\n  bones: ${bones}  mats: ${[...mats].join(", ")}\n  clips: ${obj.animations.map(a => `${a.name} ${a.duration.toFixed(2)}s ${a.tracks.length}tr`).join("; ")}`);
}
