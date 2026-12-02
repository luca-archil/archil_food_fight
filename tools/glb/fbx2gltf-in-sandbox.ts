/**
 * Step 1 of the boxer asset pipeline: FBX → GLB with FBX2glTF.
 *
 * FBX2glTF only ships an x86_64 macOS build and this Mac (arm64) has no Rosetta, so we run the Linux build in a
 * throwaway Archil sandbox: upload the binary + FBX files, convert, download the GLBs, delete the sandbox.
 *
 *   npx tsx --env-file=.env tools/glb/fbx2gltf-in-sandbox.ts
 * Output: tools/glb/out/raw/<clip>.glb
 */
import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { archil, sandboxName, sh, shq } from "../../src/lib/archil.js";
import { destroySandbox } from "../../src/agents/sandbox.js";

const RAW = "assets/raw";
const OUT = "tools/glb/out/raw";
const BIN = "tools/glb/node_modules/fbx2gltf/bin/Linux/FBX2glTF";
// Base file (downloaded "With Skin") → base; the rest are animation-only.
const NAME: Record<string, string> = {
  "Punching.fbx": "punch",
  "Idle.fbx": "idle",
  "Receive Uppercut To The Face.fbx": "hit",
  "Knocked Out.fbx": "knockout",
  "Victory.fbx": "victory",
};

await mkdir(OUT, { recursive: true });
const sb = await archil().sandboxes.create({
  name: sandboxName("sff", "glb", Date.now().toString(36)),
  baseImage: "node:24-bookworm",
  vcpuCount: 1,
  memSizeMiB: 2048,
  maxTtlSeconds: 900,
});
console.log(`sandbox ${sb.name} ready`);
try {
  await sh(sb, "mkdir -p /work/in /work/out");
  await sb.files.uploadFile(await readFile(BIN), "/work/FBX2glTF", { mode: 0o755 });
  for (const f of await readdir(RAW)) {
    if (!NAME[f]) continue;
    await sb.files.uploadFile(await readFile(`${RAW}/${f}`), `/work/in/${NAME[f]}.fbx`);
  }
  for (const n of Object.values(NAME)) {
    const r = await sh(sb, `cd /work && ./FBX2glTF --binary --input in/${n}.fbx --output out/${n} 2>&1 | tail -5; ls -la out/`, { timeoutSeconds: 300 });
    console.log(`-- ${n}\n${r.stdout.trim()}`);
  }
  for (const n of Object.values(NAME)) {
    const chunks: Uint8Array[] = [];
    await sb.files.downloadFile(`/work/out/${n}.glb`, (c) => void chunks.push(c));
    const buf = Buffer.concat(chunks);
    await writeFile(`${OUT}/${n}.glb`, buf);
    console.log(`downloaded ${n}.glb ${(buf.length / 1024).toFixed(0)} KB`);
  }
} finally {
  await destroySandbox(sb);
  console.log("sandbox deleted");
}
void shq;
