/**
 * M0 — Archil smoke test (spec §11).
 *
 * Creates a disk, mounts it --conditional from 2 sandboxes, exercises
 * checkout/checkin (second checkout must fail while the first holds it),
 * --force takeover, sync/invalidate-cache handoff, a checkpoint, a branch,
 * and mounts the branch. Every step is timed and recorded; a failed step is
 * logged and the run continues where it can, so one wrong assumption about the
 * API doesn't hide the answers to the others.
 *
 * Usage:  npm run smoke            (reads ARCHIL_API_KEY / ARCHIL_REGION from .env)
 *         npm run smoke -- --keep  (leave disk + sandboxes for poking around)
 *
 * Output: results/m0-<timestamp>.json and a summary appended to NOTES.md (local, not committed).
 */
import { Archil, type Disk, type Sandbox } from "disk";
import { mkdir, writeFile, appendFile } from "node:fs/promises";

const REGION = process.env.ARCHIL_REGION ?? "aws-us-east-1";
const KEEP = process.argv.includes("--keep");
const MNT = "/mnt/archil/matchup"; // spec §4 mount path
// Sandbox names: 1-63 lowercase letters, digits, hyphens (found by M0, not in the docs).
const RUN = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19).toLowerCase();
// Free plan caps a sandbox session at 30 min; this run needs far less.
const SANDBOX_TTL_S = 15 * 60;

if (!process.env.ARCHIL_API_KEY) {
  console.error("ARCHIL_API_KEY is not set. Put it in .env (see .env.example).");
  process.exit(1);
}

const archil = new Archil({ apiKey: process.env.ARCHIL_API_KEY, region: REGION });

type Step = {
  name: string;
  ok: boolean;
  expected?: string;
  ms: number;
  detail?: unknown;
  error?: string;
};
const steps: Step[] = [];

async function step<T>(
  name: string,
  fn: () => Promise<T>,
  opts: { expected?: string; check?: (r: T) => boolean | string } = {},
): Promise<T | undefined> {
  const t0 = performance.now();
  try {
    const r = await fn();
    const ms = Math.round(performance.now() - t0);
    const verdict = opts.check ? opts.check(r) : true;
    const ok = verdict === true;
    steps.push({
      name,
      ok,
      expected: opts.expected,
      ms,
      detail: r,
      error: ok ? undefined : typeof verdict === "string" ? verdict : "check failed",
    });
    console.log(`${ok ? "✓" : "✗"} ${name} (${ms} ms)${ok ? "" : ` — ${steps.at(-1)!.error}`}`);
    return r;
  } catch (e) {
    const ms = Math.round(performance.now() - t0);
    const error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    steps.push({ name, ok: false, expected: opts.expected, ms, error });
    console.log(`✗ ${name} (${ms} ms) — ${error}`);
    return undefined;
  }
}

/** Run a shell command in a sandbox; returns exit code + output + in-guest wall time. */
async function sh(sb: Sandbox, cmd: string, env?: Record<string, string>) {
  // Time inside the guest too, so Archil op timings exclude the control-plane round trip.
  const wrapped = `s=$(date +%s%N); ( ${cmd} ); rc=$?; e=$(date +%s%N); echo "__GUEST_MS=$(( (e-s)/1000000 ))" >&2; exit $rc`;
  const r = await sb.exec(`bash -c ${shq(wrapped)}`, { env });
  const m = r.stderr.match(/__GUEST_MS=(\d+)/);
  return {
    exitCode: r.exitCode ?? -1,
    stdout: r.stdout.trim(),
    stderr: r.stderr.replace(/__GUEST_MS=\d+\n?/, "").trim(),
    guestMs: m ? Number(m[1]) : undefined,
  };
}
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const exit0 = (r: { exitCode: number; stderr: string }) => r.exitCode === 0 || `exit ${r.exitCode}: ${r.stderr}`;
const nonzero = (r: { exitCode: number }) => r.exitCode !== 0 || "expected failure but command succeeded";

let disk: Disk | undefined;
let diskToken: string | null = null;
const sandboxes: Sandbox[] = [];

async function main() {
  console.log(`M0 smoke test — region ${REGION}, run ${RUN}\n`);

  // 1. Disk
  const created = await step("disk: create", () => archil.disks.create({ name: `sff-m0-${RUN}` }));
  if (!created) return;
  disk = created.disk;
  diskToken = created.token;
  console.log(`  disk ${disk.id}`);

  // 2. Two sandboxes, both mounting the disk in conditional mode (multiple writers).
  const mounts = [{ disk: disk.id, path: MNT, conditional: true }];
  const mk = (n: string) =>
    step(`sandbox ${n}: create + conditional mount`, () =>
      archil.sandboxes.create({
        name: `sff-m0-${n}-${RUN}`,
        baseImage: "node:24-bookworm",
        mounts,
        maxTtlSeconds: SANDBOX_TTL_S,
        labels: { app: "sff", run: RUN },
      } as Parameters<typeof archil.sandboxes.create>[0]),
    );
  const [A, B] = await Promise.all([mk("a"), mk("b")]);
  if (A) sandboxes.push(A);
  if (B) sandboxes.push(B);
  if (!A || !B) return;

  await step("sandbox a: archil CLI present", () => sh(A, "which archil && archil version"), { check: exit0 });
  await step("sandbox a: mount visible", () => sh(A, `mount | grep ${MNT}; ls -la ${MNT}`), { check: exit0 });

  // 3. Conditional writes from both sides, no checkout needed.
  await step("a: write without checkout", () =>
    sh(A, `mkdir -p ${MNT}/evidence/a/r1 ${MNT}/tasks/locks && echo '{"from":"a"}' > ${MNT}/matchup.json && archil sync ${MNT}`),
    { check: exit0 },
  );
  await step("b: write without checkout", () =>
    sh(B, `mkdir -p ${MNT}/evidence/b/r1 && echo hi-from-b > ${MNT}/evidence/b/r1/hello.md && archil sync ${MNT}`),
    { check: exit0 },
  );
  await step("b: invalidate-cache then read a's file", () =>
    sh(B, `archil invalidate-cache ${MNT} && cat ${MNT}/matchup.json`),
    { check: (r) => (r.exitCode === 0 && r.stdout.includes('"a"')) || `got: ${r.stdout} ${r.stderr}` },
  );

  // 4. Delegations: A checks out its evidence folder; B must be locked out.
  const lockPath = `${MNT}/evidence/a/r1`;
  await step("a: checkout evidence/a/r1", () => sh(A, `archil checkout ${lockPath}`), { check: exit0 });
  await step("a: write under its checkout", () =>
    sh(A, `echo claim-1 > ${lockPath}/a-001.md && archil delegations ${MNT}`),
    { check: exit0 },
  );
  await step("sdk: listDelegations shows a's lock", () => disk!.listDelegations(), {
    check: (d) => d.length > 0 || "no delegations listed",
  });
  await step("b: write into a's checkout is rejected", () =>
    sh(B, `echo tamper > ${lockPath}/tamper.md`),
    { expected: "EROFS", check: nonzero },
  );
  await step("b: second checkout of same path fails", () => sh(B, `archil checkout ${lockPath}`), {
    expected: "fails while a holds it",
    check: nonzero,
  });

  // Task-claim pattern: lock dir per task. Two agents race for the same task.
  await step("task claim race: a and b checkout tasks/locks/a-001 concurrently", async () => {
    await sh(A, `mkdir -p ${MNT}/tasks/locks/a-001 && archil sync ${MNT}`);
    await sh(B, `archil invalidate-cache ${MNT}`);
    const [ra, rb] = await Promise.all([
      sh(A, `archil checkout ${MNT}/tasks/locks/a-001`),
      sh(B, `archil checkout ${MNT}/tasks/locks/a-001`),
    ]);
    return { a: ra, b: rb, winners: [ra.exitCode === 0 && "a", rb.exitCode === 0 && "b"].filter(Boolean) };
  }, { expected: "exactly one winner", check: (r) => r.winners.length === 1 || `winners: ${r.winners.join(",") || "none"}` });

  // 5. Checkin releases; B can then check out normally.
  await step("a: checkin evidence/a/r1", () => sh(A, `archil checkin ${lockPath}`), { check: exit0 });
  await step("b: checkout after checkin succeeds", () =>
    sh(B, `archil checkout ${lockPath} && archil checkin ${lockPath}`),
    { check: exit0 },
  );

  // 6. Forced takeover (simulated crash: A holds the lock and never releases it).
  await step("a: re-checkout and hold (simulated crashed agent)", () =>
    sh(A, `archil checkout ${lockPath} && echo unsent-maybe > ${lockPath}/a-002.md`),
    { check: exit0 },
  );
  await step("b: plain checkout refused", () => sh(B, `archil checkout ${lockPath}`), { check: nonzero });
  await step("b: checkout --force takes over", () =>
    // Docs say "with confirmation prompt"; the CLI actually refuses non-interactively and asks for --yes.
    sh(B, `archil checkout ${lockPath} --force --yes`),
    { check: exit0 },
  );
  await step("b: write after takeover + sync", () =>
    sh(B, `echo takeover-by-b > ${lockPath}/a-003.md && archil sync ${MNT} && ls ${lockPath}`),
    { check: exit0 },
  );
  // The safety property for agents: a stale (taken-over) agent must not land writes in the new owner's folder.
  // Record what the stale client sees (write/fsync/archil sync exit codes), then check the disk from B.
  await step("a (stale): write + archil sync after losing delegation — observe", () =>
    sh(A, `echo late > ${lockPath}/a-004.md; echo "write=$?"; archil sync ${MNT}; echo "archil_sync=$?"; archil status ${MNT} | grep -i state`),
  );
  await step("b: stale a's write did NOT land on disk", () =>
    sh(B, `archil invalidate-cache ${MNT} && ls ${lockPath} && test -e ${lockPath}/a-004.md`),
    { expected: "a-004.md absent", check: nonzero },
  );
  await step("a: status after revoke", () => sh(A, `archil status ${MNT}`));
  await step("b: checkin after takeover", () => sh(B, `archil checkin ${lockPath}`), { check: exit0 });

  // 7. Checkpoint (CLI only, from a mounted client).
  await step("a: sync before checkpoint", () => sh(A, `archil sync ${MNT}`));
  await step("b: checkpoint 'planned'", () => sh(B, `archil checkpoints create ${MNT} planned`), { check: exit0 });
  await step("b: write after checkpoint (must not appear in branch)", () =>
    sh(B, `echo after-checkpoint > ${MNT}/after.md && archil sync ${MNT}`),
    { check: exit0 },
  );
  await step("b: checkpoints list (CLI)", () =>
    sh(B, `archil checkpoints list ${disk!.id} --region ${REGION} --json`),
  );

  // 8. Branch (SDK has createBranch even though the docs only show the CLI).
  await step("sdk: createBranch fork-1 from 'planned'", () =>
    disk!.createBranch({ name: "fork-1", fromCheckpoint: "planned" }),
  );
  await step("sdk: listBranches", () => disk!.listBranches());

  // 9. Mount the branch. Sandbox mounts have no branch field, so mount it by hand
  //    inside sandbox A (which still has the root mounted — answers open question 2).
  if (diskToken) {
    await step("a: mount branch fork-1 alongside root (manual archil mount --branch)", () =>
      sh(
        A,
        `mkdir -p /mnt/fork && archil mount ${disk!.id} /mnt/fork --region ${REGION} --branch fork-1 --conditional && ls -la /mnt/fork`,
        { ARCHIL_MOUNT_TOKEN: diskToken! },
      ),
      { check: exit0 },
    );
    await step("branch: has pre-checkpoint file matchup.json", () => sh(A, `cat /mnt/fork/matchup.json`), { check: exit0 });
    await step("branch: has takeover file a-003.md", () => sh(A, `cat /mnt/fork/evidence/a/r1/a-003.md`), { check: exit0 });
    await step("branch: lacks post-checkpoint after.md", () => sh(A, `test -e /mnt/fork/after.md`), {
      check: nonzero,
    });
    await step("branch: write is isolated from root", () =>
      sh(A, `echo fork-only > /mnt/fork/fork.md && archil sync /mnt/fork && archil invalidate-cache ${MNT} && ! test -e ${MNT}/fork.md && echo isolated`),
      { check: exit0 },
    );
    await step("a: unmount branch", () => sh(A, `archil unmount /mnt/fork`), { check: exit0 });
  } else {
    steps.push({ name: "branch mount", ok: false, ms: 0, error: "createDisk returned no token" });
  }

  // 10. Disk read without a mount (S3 API via SDK) — future share-page path.
  await step("sdk: getObject matchup.json (S3 API)", async () =>
    new TextDecoder().decode(await disk!.getObject("matchup.json")),
  );
  await step("sdk: listObjects evidence/ recursive", async () =>
    (await disk!.listObjects("evidence/", { recursive: true })).objects?.map((o: { key: string }) => o.key),
  );
}

async function cleanup() {
  if (KEEP) {
    console.log(`\n--keep: leaving disk ${disk?.id} and ${sandboxes.length} sandboxes`);
    return;
  }
  // Sandbox-managed mounts are flushed by a clean stop (docs: "What survives a crash").
  await Promise.all(
    sandboxes.map((sb) =>
      step(`cleanup: stop+delete ${sb.name}`, async () => {
        await sb.stop();
        await sb.delete();
      }),
    ),
  );
  if (disk) await step("cleanup: delete disk", () => disk!.delete());
}

async function report() {
  const passed = steps.filter((s) => s.ok).length;
  const out = { run: RUN, region: REGION, diskId: disk?.id, passed, total: steps.length, steps };
  await mkdir("results", { recursive: true });
  const file = `results/m0-${RUN}.json`;
  await writeFile(file, JSON.stringify(out, null, 2));

  const timing = (name: string) => {
    const s = steps.find((x) => x.name.startsWith(name));
    if (!s) return "—";
    const g = (s.detail as { guestMs?: number } | undefined)?.guestMs;
    return g !== undefined ? `${s.ms} ms (in-guest ${g} ms)` : `${s.ms} ms`;
  };
  const md = [
    `\n## M0 smoke run ${RUN} (${REGION}) — ${passed}/${steps.length} steps passed`,
    "",
    "| Operation | Wall time from orchestrator |",
    "|---|---|",
    `| Create disk | ${timing("disk: create")} |`,
    `| Create sandbox + conditional mount (a) | ${timing("sandbox a: create")} |`,
    `| Create sandbox + conditional mount (b) | ${timing("sandbox b: create")} |`,
    `| checkout | ${timing("a: checkout evidence")} |`,
    `| checkout --force takeover | ${timing("b: checkout --force")} |`,
    `| checkin | ${timing("a: checkin")} |`,
    `| checkpoint create (CLI) | ${timing("b: checkpoint")} |`,
    `| createBranch (SDK) | ${timing("sdk: createBranch")} |`,
    `| mount branch in sandbox | ${timing("a: mount branch")} |`,
    "",
    "Failed / unexpected steps:",
    ...(steps.filter((s) => !s.ok).map((s) => `- ${s.name}: ${s.error}`) || []),
    steps.every((s) => s.ok) ? "- none" : "",
    `\nRaw results: \`${file}\``,
    "",
  ].join("\n");
  await appendFile("NOTES.md", md);
  console.log(`\n${passed}/${steps.length} steps passed. Results: ${file} (summary appended to NOTES.md)`);
}

try {
  await main();
} finally {
  await cleanup();
  await report();
}
