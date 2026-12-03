import { readFile } from "node:fs/promises";
import { asset } from "../lib/assets.js";
import type { Disk, Sandbox, SandboxNetwork } from "disk";
import { archil, MNT, ms, REGION, sandboxName, sh } from "../lib/archil.js";

/** Pinned Claude Code for agents (≥ 2 weeks old on 2026-12-01). Bump → a new template sandbox gets built. */
export const CLAUDE_CODE_VERSION = "2.1.326";
const TEMPLATE_NAME = sandboxName("sff-agent-tpl-cc", CLAUDE_CODE_VERSION.replace(/\./g, "-"));
const BASE_IMAGE = "node:24-bookworm";
/**
 * Sandbox shape. Archil admits a sandbox only if the plan has vcpu × maxTtl vCPU-hours left (reserved up front —
 * found in M1, not in the docs), so keep both small: an agent idles on network I/O most of the time anyway.
 */
const VCPU = Number(process.env.SFF_SANDBOX_VCPU ?? 1);
const MEM_MIB = Number(process.env.SFF_SANDBOX_MEM_MIB ?? 2048);
const AGENT_TTL_S = Number(process.env.SFF_AGENT_TTL_S ?? 1200);
const TEMPLATE_TTL_S = 600;

/** Files uploaded into every agent sandbox at /opt/sff/bin (small; uploaded per run so edits apply immediately). */
const TOOL_FILES = ["sandbox/bin/extract.mjs", "sandbox/bin/sff-fetch.mjs", "sandbox/bin/sff-run-task.sh", "sandbox/bin/sff-run-judge.sh", "sandbox/bin/sff-run-agent.sh"];

/** Domains agents must never reach (spec §13). Enforced by the Archil firewall on paid plans; sff-fetch also refuses them. */
const DENY_DOMAINS = [
  "yelp.com", "*.yelp.com",
  "beliapp.com", "*.beliapp.com",
  "tripadvisor.com", "*.tripadvisor.com",
  "maps.google.com", "maps.app.goo.gl",
];

export type AgentSandboxOptions = {
  disk: Disk;
  agentId: string;
  runId: string;
  /** Fork a prepared template sandbox (Claude Code preinstalled) instead of installing per sandbox. */
  useTemplate?: boolean;
  /** Paid plans only: set an egress policy (deny review sites) and, optionally, broker the Anthropic key. */
  firewall?: boolean;
  /**
   * "research" (default): open web minus review sites. "lockdown": nothing but the Anthropic API — the judge decides
   * from what's on the disk only. Only applies with `firewall`.
   */
  egress?: "research" | "lockdown";
  brokerAnthropicKey?: boolean;
  timings?: Record<string, number>;
  /** mount only this subdirectory of the disk at MNT (restaurant disks: profiles/<rev>) */
  subdirectory?: string;
  /** start with no disk mounted (forks mount a branch themselves with `archil mount --branch`) */
  noMount?: boolean;
  /** mount the disk read-only (for jobs that only read a fight) */
  readOnly?: boolean;
};

/**
 * Build the network policy. On the Free plan this must be undefined (custom policies are refused with 403).
 * With brokering, the key lives in the Archil egress proxy, not in the sandbox: the proxy overwrites x-api-key on
 * requests to api.anthropic.com (docs: transform headers "overwrite values supplied by the sandbox").
 */
function networkPolicy(opts: AgentSandboxOptions): SandboxNetwork | undefined {
  if (!opts.firewall) return undefined;
  const allow: NonNullable<SandboxNetwork["egress"]>["allow"] = [];
  if (opts.brokerAnthropicKey) {
    allow.push({ target: "api.anthropic.com", transform: { headers: { "x-api-key": process.env.ANTHROPIC_API_KEY! } } });
  }
  if (opts.egress === "lockdown") {
    if (!opts.brokerAnthropicKey) allow.push("api.anthropic.com");
    return { egress: { default: "deny", allow } };
  }
  return { egress: { default: "allow", deny: DENY_DOMAINS, allow } };
}

/** Env for the agent process. Without brokering the real key has to be passed in (Free plan, M1 dev). */
export function agentEnv(opts: Pick<AgentSandboxOptions, "brokerAnthropicKey">): Record<string, string> {
  if (opts.brokerAnthropicKey) return { ANTHROPIC_API_KEY: "brokered-by-archil-egress-proxy" };
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set (put it in .env)");
  return { ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
}

async function installClaudeCode(sb: Sandbox) {
  const r = await sh(sb, `npm install -g --no-fund --no-audit @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} >/tmp/npm.log 2>&1 && claude --version`, {
    timeoutSeconds: 600,
  });
  if (r.exitCode !== 0) throw new Error(`claude code install failed: ${r.stderr || r.stdout}`);
}

/**
 * A stopped sandbox with Claude Code installed and no disks mounted. Agent sandboxes are forks of it, so each agent
 * skips the npm install (Archil sandbox fork = checkpoint + branch of the template's root disk).
 *
 * Built safely: the install runs in a `<name>-build-<random>` sandbox, and only a finished build is forked to the real
 * name — so a sandbox with the template's name is always complete, even if a run dies mid-build. One build per process
 * (agents start in parallel); if another process finishes first, its template is used and ours is discarded. The
 * finished build stays, stopped, as the template's parent (one per Claude Code version).
 */
let templateP: Promise<Sandbox> | undefined;
export function ensureTemplate(timings?: Record<string, number>): Promise<Sandbox> {
  templateP ??= buildTemplate(timings).catch((e) => {
    templateP = undefined;
    throw e;
  });
  return templateP;
}

async function findTemplate(): Promise<Sandbox | undefined> {
  // Exact-name match on our side too: never trust a server-side filter alone.
  return (await archil().sandboxes.list({ name: TEMPLATE_NAME })).find((s) => s.name === TEMPLATE_NAME);
}

async function buildTemplate(timings?: Record<string, number>): Promise<Sandbox> {
  let tpl = await findTemplate();
  if (!tpl) {
    console.log(`  building agent template ${TEMPLATE_NAME} (one-time)…`);
    const buildName = sandboxName(TEMPLATE_NAME, "build", Math.random().toString(36).slice(2, 8));
    const [build, createMs] = await ms(() =>
      archil().sandboxes.create({ name: buildName, baseImage: BASE_IMAGE, vcpuCount: VCPU, memSizeMiB: MEM_MIB, maxTtlSeconds: TEMPLATE_TTL_S }),
    );
    try {
      const [, installMs] = await ms(() => installClaudeCode(build));
      if (timings) Object.assign(timings, { template_create_ms: createMs, template_install_ms: installMs });
      await build.stop();
      tpl = await build.fork({ name: TEMPLATE_NAME });
      // The build stays (stopped) as the template's parent: Archil can't delete a sandbox that has forks.
    } catch (e) {
      // Install failed, or another process forked its template first: discard our build (it has no forks).
      await destroySandbox(build);
      tpl = await findTemplate();
      if (!tpl) throw e;
    }
  }
  if (tpl.status !== "stopped") await tpl.stop();
  return tpl;
}

/** Create (or fork from the template) one agent sandbox with the matchup disk mounted in conditional mode. */
export async function createAgentSandbox(opts: AgentSandboxOptions): Promise<Sandbox> {
  const t = opts.timings ?? {};
  const name = sandboxName("sff", opts.runId, opts.agentId);
  const mounts = opts.noMount
    ? []
    : [{ disk: opts.disk.id, path: MNT, ...(opts.readOnly ? { readOnly: true } : { conditional: true }), ...(opts.subdirectory ? { subdirectory: opts.subdirectory } : {}) }];
  const network = networkPolicy(opts);

  // Step 1: get a sandbox. Everything after this point cleans it up on failure
  // (M1: a failed updateNetwork once left a running fork behind).
  let sb: Sandbox;
  if (opts.useTemplate) {
    const tpl = await ensureTemplate(t);
    [sb, t.fork_ms] = await ms(() => tpl.fork({ name }));
  } else {
    [sb, t.create_with_mount_ms] = await ms(() =>
      archil().sandboxes.create({ name, baseImage: BASE_IMAGE, vcpuCount: VCPU, memSizeMiB: MEM_MIB, mounts, network, maxTtlSeconds: AGENT_TTL_S }),
    );
  }

  try {
    if (opts.useTemplate) {
      // Fork can't take mounts (or env/network), so: fork → stop → start with the matchup disk mounted.
      if (sb.status !== "stopped") [, t.fork_stop_ms] = await ms(() => sb.stop());
      [, t.start_with_mount_ms] = await ms(() => sb.start({ mounts }));
      // The fork inherits the template's short TTL; give the agent its own session length.
      await sb.setTimeout({ timeoutSeconds: AGENT_TTL_S });
      if (network) await sb.updateNetwork(network);
    } else {
      [, t.install_ms] = await ms(() => installClaudeCode(sb));
    }
    [, t.upload_tools_ms] = await ms(() => uploadTools(sb));
    return sb;
  } catch (e) {
    await destroySandbox(sb);
    throw e;
  }
}

export async function uploadTools(sb: Sandbox) {
  await sh(sb, "mkdir -p /opt/sff/bin /opt/sff/run");
  for (const f of TOOL_FILES) {
    const dest = `/opt/sff/bin/${f.split("/").pop()}`;
    await sb.files.uploadFile(await readFile(asset(f)), dest, { mode: 0o755 });
  }
  // `sff-fetch` on PATH for the agent.
  const r = await sh(sb, "ln -sf /opt/sff/bin/sff-fetch.mjs /opt/sff/bin/sff-fetch && /opt/sff/bin/sff-fetch 2>&1 | head -1");
  if (!r.stdout.includes("usage")) throw new Error(`sff-fetch not runnable: ${r.stdout} ${r.stderr}`);
}

export async function uploadText(sb: Sandbox, path: string, text: string) {
  await sb.files.uploadFile(new TextEncoder().encode(text), path, { mode: 0o644 });
}

const CONTROL: Record<string, string> = {
  "aws-us-east-1": "https://control.green.us-east-1.aws.prod.archil.com",
  "aws-us-west-2": "https://control.green.us-west-2.aws.prod.archil.com",
  "aws-eu-west-1": "https://control.green.eu-west-1.aws.prod.archil.com",
};
/** Developer/Team list prices (docs: Pricing & Billing), for the estimate when the usage API isn't available. */
const LIST = { vcpu_hour: 0.055, gib_hour: 0.02 };

/** cost_usd = what this account pays (0 on plans without sandbox pricing, e.g. our Enterprise org); list_usd = the same
 *  usage at Developer/Team list prices, which is the number to quote publicly. */
export type SandboxCost = { sandbox: string; cost_usd: number; list_usd: number; vcpu_hours: number; source: "api" | "estimate" };

/**
 * Sandbox compute cost. The SDK has no method for it, so call GET /api/sandboxes/{id}/usage; when that's
 * unavailable (e.g. billing_unavailable in a region), estimate from size × time since the sandbox started.
 */
export async function sandboxCost(sb: Sandbox): Promise<SandboxCost> {
  try {
    const r = await fetch(`${CONTROL[REGION]}/api/sandboxes/${sb.id}/usage`, { headers: { Authorization: `Bearer ${process.env.ARCHIL_API_KEY}` } });
    const j = (await r.json()) as { success?: boolean; data?: { cost: number; vcpu_hours: number; memory_gib_hours: number } };
    if (r.ok && j.success && j.data) {
      const d = j.data;
      return { sandbox: sb.name, cost_usd: d.cost, list_usd: d.vcpu_hours * LIST.vcpu_hour + d.memory_gib_hours * LIST.gib_hour, vcpu_hours: d.vcpu_hours, source: "api" };
    }
  } catch {
    /* fall through to the estimate */
  }
  const hours = (Date.now() - new Date(sb.runningAt ?? sb.createdAt).getTime()) / 3_600_000;
  const vcpuH = sb.vcpuCount * hours;
  const list = vcpuH * LIST.vcpu_hour + (sb.memSizeMiB / 1024) * hours * LIST.gib_hour;
  return { sandbox: sb.name, cost_usd: list, list_usd: list, vcpu_hours: vcpuH, source: "estimate" };
}

/** Clean stop flushes mounted disks (docs: "What survives a crash"); then delete the sandbox's root disk. */
export async function destroySandbox(sb: Sandbox): Promise<SandboxCost | undefined> {
  let cost: SandboxCost | undefined;
  try {
    await sb.refresh();
    cost = await sandboxCost(sb);
    if (sb.status !== "stopped" && sb.status !== "exited" && sb.status !== "failed") await sb.stop();
    await sb.delete();
  } catch (e) {
    console.error(`  ! could not delete sandbox ${sb.name}: ${e}`);
  }
  return cost;
}

export type EgressCheck = { yelp_blocked?: boolean; open_web_ok?: boolean; anthropic_via_broker?: boolean; raw: string };

/**
 * Prove the isolation claims from inside the sandbox (DevRel-worthy, and catches misconfigured policies):
 * review sites are unreachable, the open web works, and a request carrying a dummy key still authenticates
 * because Archil's egress proxy injects the real one.
 */
export async function checkEgress(sb: Sandbox, opts: Pick<AgentSandboxOptions, "firewall" | "brokerAnthropicKey">): Promise<EgressCheck> {
  const code = (url: string, extra = "") =>
    `curl -s -o /dev/null -w '%{http_code}' --max-time 10 ${extra} ${url} || echo "fail"`;
  const r = await sh(
    sb,
    [
      `echo "yelp=$(${code("https://www.yelp.com/")})"`,
      `echo "web=$(${code("https://en.wikipedia.org/wiki/Burrito")})"`,
      `echo "anthropic=$(${code("https://api.anthropic.com/v1/models", "-H 'x-api-key: brokered-by-archil-egress-proxy' -H 'anthropic-version: 2023-06-01'")})"`,
    ].join("; "),
  );
  const get = (k: string) => r.stdout.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1]?.trim() ?? "";
  const status = (k: string) => get(k).replace(/fail$/, "").trim();
  return {
    yelp_blocked: opts.firewall ? !/^[23]\d\d$/.test(status("yelp")) : undefined,
    open_web_ok: /^[23]\d\d$/.test(status("web")),
    anthropic_via_broker: opts.brokerAnthropicKey ? status("anthropic") === "200" : undefined,
    raw: r.stdout.trim().replace(/\n/g, " "),
  };
}
