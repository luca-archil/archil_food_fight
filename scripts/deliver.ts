/**
 * Deliver a finished fight (and its what-ifs) to someone else's Archil disk, using only that disk's token.
 *
 *   SFF_DELIVER_TOKEN=… npm run deliver -- --disk dsk-ours --to dsk-theirs --id <delivery-id> [--by login]
 *
 * A short-lived sandbox mounts our fight disk read-only and theirs with their token (`archil mount --conditional`),
 * copies the fight into `sf-food-fights/<fight-id>/` on their disk, writes a README, syncs, and takes a checkpoint
 * on their disk. Left out: the saved full copies of source articles (every `snapshots/` folder) and raw agent transcripts
 * (`log/agents/`, which can contain page text) — every claim keeps its short quote and link. The token is read from
 * the environment only, never logged or stored; status goes to `deliveries/<id>.json` on the registry disk.
 */
import { parseArgs } from "node:util";
import { archil, getJson, MNT, putJson, REGION, sh, shq } from "../src/lib/archil.js";
import { createAgentSandbox, destroySandbox } from "../src/agents/sandbox.js";
import { markConnected, registryDisk } from "../src/registry/registry.js";
import type { Matchup } from "../src/matchup/plan.js";

const { values: a } = parseArgs({ options: { disk: { type: "string" }, to: { type: "string" }, id: { type: "string" }, by: { type: "string", default: "cli" } } });
const token = process.env.SFF_DELIVER_TOKEN ?? "";
if (!a.disk || !a.to || !a.id || !token || !/^dsk-[0-9a-f]+$/.test(a.to) || !/^[A-Za-z0-9_-]{1,80}$/.test(a.id)) {
  console.error("usage: SFF_DELIVER_TOKEN=… npm run deliver -- --disk dsk-… --to dsk-… --id <id>");
  process.exit(2);
}
const redact = (s: string) => s.split(token).join("<token>");
const reg = await registryDisk();
const key = `deliveries/${a.id}.json`;
type Delivery = {
  id: string; by: string; fight_disk: string; to_disk: string; status: "running" | "delivered" | "failed";
  started_at: string; finished_at?: string; folder?: string; checkpoint?: string; files?: number; bytes?: number; error?: string;
};
const rec: Delivery = { id: a.id, by: a.by!, fight_disk: a.disk, to_disk: a.to, status: "running", started_at: new Date().toISOString() };
await putJson(reg, key, rec);

const THEIRS = "/mnt/theirs";
let sb: Awaited<ReturnType<typeof createAgentSandbox>> | undefined;
try {
  const disk = await archil().disks.get(a.disk);
  const m = (await getJson<Matchup>(disk, "matchup.json"))!;
  const folder = `sf-food-fights/${m.id}`;
  sb = await createAgentSandbox({ disk, agentId: "deliver", runId: `dl-${a.id}`.slice(0, 40), useTemplate: true, readOnly: true });

  // 1. Mount their disk with their token (only this exec sees it).
  const mnt = await sh(sb, `mkdir -p ${THEIRS} && archil mount ${a.to} ${THEIRS} --region ${REGION} --conditional 2>&1 | tail -3`, { env: { ARCHIL_MOUNT_TOKEN: token } });
  if (mnt.exitCode !== 0 || /error|denied|unauthor|expired|failed/i.test(mnt.stdout)) {
    throw new Error(`Couldn't mount ${a.to}: check the disk ID, that it's in ${REGION}, and that the token hasn't expired or been used. (${redact(mnt.stdout).trim().slice(-160)})`);
  }

  // 2. Copy the fight, minus saved article copies and raw transcripts.
  const readme = [
    `# ${m.restaurant_a} vs ${m.restaurant_b}`,
    ``,
    `An SF Food Fights bout (focus: ${m.category}), delivered from Archil disk ${a.disk} on ${new Date().toISOString().slice(0, 10)}.`,
    ``,
    `- \`plan.json\`, \`tasks/\` — the research questions for each corner`,
    `- \`evidence/<side>/<agent>/\` — each agent's claims (\`*.claims.json\`, with short quotes + source links) and notes`,
    `- \`claims/index.json\` — every claim with its validation result`,
    `- \`case/\`, \`rebuttals/\` — each corner's arguments; \`verdict.json\` — the judge's scores and calls`,
    `- \`forks/<name>/\` — "what if…?" re-runs (their own cases, rebuttals and verdict)`,
    `- \`log/events.jsonl\` — everything that happened, including Archil checkouts and checkpoints`,
    ``,
    `Not included: full saved copies of the source articles (follow the links in each claim instead) and raw agent transcripts.`,
    ``,
  ].join("\n");
  const cmd = [
    `set -e`,
    `dest=${shq(`${THEIRS}/${folder}`)}`,
    `mkdir -p "$dest"`,
    `cd ${MNT}`,
    // every file except: snapshots (full article copies), agent transcripts, lock dirs, Archil internals
    `find . -type f ! -path '*/snapshots/*' ! -path './log/agents/*' ! -path './forks/*/log/agents/*' ! -path './tasks/locks/*' ! -path './.archil/*' -print0 > /tmp/files`,
    `n=$(tr -cd '\\0' < /tmp/files | wc -c)`,
    `bytes=$(xargs -0 -r cat < /tmp/files | wc -c)`,
    `xargs -0 -r cp --parents -t "$dest" < /tmp/files`,
    `printf '%s' ${shq(readme)} > "$dest/README.md"`,
    // marker: who sent which fight here, and when (lets a disk's owner — or an internal count — recognize deliveries)
    `printf '%s' ${shq(JSON.stringify({ source: "sf-food-fights", delivery_id: a.id, by: a.by, fight_id: m.id, fight: `${m.restaurant_a} vs ${m.restaurant_b}`, from_disk: a.disk, delivered_at: new Date().toISOString() }, null, 2))} > "$dest/.delivered.json"`,
    `archil sync ${THEIRS}`,
    `echo "files=$n bytes=$bytes"`,
  ].join("\n");
  const cp = await sh(sb, cmd, { timeoutSeconds: 600 });
  if (cp.exitCode !== 0) throw new Error(`copy failed: ${redact(cp.stdout + cp.stderr).trim().slice(-200)}`);
  const files = Number(cp.stdout.match(/files=(\d+)/)?.[1] ?? 0);
  const bytes = Number(cp.stdout.match(/bytes=(\d+)/)?.[1] ?? 0);

  // 3. Checkpoint on their disk, then unmount.
  const cpName = `sff-${m.id}`.slice(0, 100);
  const ck = await sh(sb, `archil checkpoints create ${THEIRS} ${shq(cpName)} 2>&1 || archil checkpoints create ${THEIRS} ${shq(`${cpName}-${Date.now()}`)} 2>&1`);
  const checkpoint = ck.stdout.match(/Checkpoint '([^']+)' created/)?.[1];
  await sh(sb, `archil unmount ${THEIRS}`);
  Object.assign(rec, { status: "delivered", folder, checkpoint, files, bytes });
  // A delivery proves a working Archil account: bonus runs + their name on the fights they run.
  if (a.by && a.by !== "cli") await markConnected(a.by, a.to!).catch((e) => console.error(`could not mark connected: ${e}`));
  console.log(`delivered ${files} files (${(bytes / 1024).toFixed(0)} KB) to ${a.to}:${folder}${checkpoint ? ` · checkpoint ${checkpoint}` : ""}`);
} catch (e) {
  rec.status = "failed";
  rec.error = redact(e instanceof Error ? e.message : String(e));
  console.error(`delivery failed: ${rec.error}`);
} finally {
  if (sb) await destroySandbox(sb);
  rec.finished_at = new Date().toISOString();
  await putJson(reg, key, rec);
  process.exit(rec.status === "delivered" ? 0 : 1);
}
