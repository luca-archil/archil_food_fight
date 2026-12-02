/**
 * Step 2 of the boxer asset pipeline: merge the per-file GLBs into one, with every animation as a named clip,
 * then optimize + meshopt-compress.
 *
 *   node tools/glb/merge.mjs   (run after fbx2gltf-in-sandbox.ts)
 * Output: web/public/models/boxer.glb
 */
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS, EXTMeshoptCompression } from "@gltf-transform/extensions";
import { dedup, prune, resample, weld, quantize, meshopt, simplify } from "@gltf-transform/functions";
import { MeshoptEncoder, MeshoptSimplifier } from "meshoptimizer";
import { mkdir } from "node:fs/promises";

const DIR = new URL("./out/raw/", import.meta.url).pathname;
const OUT = new URL("../../web/public/models/boxer.glb", import.meta.url).pathname;
const SIMPLIFY = Number(process.env.SIMPLIFY ?? "1"); // keep this fraction of triangles (1 = off)

await MeshoptEncoder.ready;
await MeshoptSimplifier.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ "meshopt.encoder": MeshoptEncoder });

const base = await io.read(DIR + "punch.glb");
const root = base.getRoot();
const byName = new Map(root.listNodes().map((n) => [n.getName(), n]));
root.listAnimations().forEach((a) => (a.listChannels().length ? a.setName("punch") : a.dispose()));

for (const clip of ["idle", "hit", "knockout", "victory"]) {
  const src = await io.read(DIR + clip + ".glb");
  for (const anim of src.getRoot().listAnimations()) {
    if (!anim.listChannels().length) continue;
    const dst = base.createAnimation(clip);
    let missing = 0;
    for (const ch of anim.listChannels()) {
      const target = byName.get(ch.getTargetNode()?.getName());
      if (!target) { missing++; continue; }
      const s = ch.getSampler();
      const copy = (acc) => base.createAccessor().setType(acc.getType()).setArray(acc.getArray().slice());
      const sampler = base.createAnimationSampler().setInput(copy(s.getInput())).setOutput(copy(s.getOutput())).setInterpolation(s.getInterpolation());
      dst.addSampler(sampler).addChannel(base.createAnimationChannel().setTargetNode(target).setTargetPath(ch.getTargetPath()).setSampler(sampler));
    }
    console.log(`+ ${clip}: ${dst.listChannels().length} channels${missing ? ` (${missing} unmatched)` : ""}`);
  }
}

// Every accessor needs a buffer before writing.
const buffer = root.listBuffers()[0];
root.listAccessors().forEach((a) => a.setBuffer(buffer));

await base.transform(
  dedup(),
  weld(),
  ...(SIMPLIFY < 1 ? [simplify({ simplifier: MeshoptSimplifier, ratio: SIMPLIFY, error: 0.001 })] : []),
  resample(), // drop redundant keyframes
  prune(),
  quantize(),
  meshopt({ encoder: MeshoptEncoder, level: "medium" }),
);

console.log("clips:", root.listAnimations().map((a) => a.getName()).join(", "));
console.log("materials:", root.listMaterials().map((m) => m.getName()).join(", "), "| textures:", root.listTextures().length);
console.log("meshes:", root.listMeshes().map((m) => `${m.getName()}(${m.listPrimitives().map((p) => p.getAttribute("POSITION").getCount()).join("+")}v)`).join(", "));
await mkdir(new URL("../../web/public/models/", import.meta.url).pathname, { recursive: true });
await io.write(OUT, base);
const { size } = await (await import("node:fs/promises")).stat(OUT);
console.log(`wrote ${OUT} ${(size / 1024).toFixed(0)} KB`);
void EXTMeshoptCompression;
