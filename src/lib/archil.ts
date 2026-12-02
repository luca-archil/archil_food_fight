import { Archil, type Disk, type Sandbox } from "disk";

export const REGION = process.env.ARCHIL_REGION ?? "aws-us-east-1";
/** Spec §4 mount path for the matchup disk inside agent sandboxes. */
export const MNT = "/mnt/archil/matchup";

let client: Archil | undefined;
export function archil(): Archil {
  if (!process.env.ARCHIL_API_KEY) throw new Error("ARCHIL_API_KEY is not set (put it in .env)");
  client ??= new Archil({ apiKey: process.env.ARCHIL_API_KEY, region: REGION });
  return client;
}

/** Sandbox names: 1–63 lowercase letters, digits, hyphens, alphanumeric at both ends (M0 finding). */
export function sandboxName(...parts: string[]): string {
  return parts
    .join("-")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 63)
    .replace(/-$/, "");
}

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export type ShResult = { exitCode: number; stdout: string; stderr: string };

/**
 * Run a bash command in a sandbox. `onLine` receives complete stdout lines as they stream
 * (used to turn agent/wrapper output into live events).
 */
export async function sh(
  sb: Sandbox,
  cmd: string,
  opts: { env?: Record<string, string>; onLine?: (line: string) => void; timeoutSeconds?: number; cwd?: string } = {},
): Promise<ShResult> {
  let buf = "";
  const dec = new TextDecoder();
  const r = await sb.exec(`bash -c ${shq(cmd)}`, {
    env: opts.env,
    cwd: opts.cwd,
    timeoutSeconds: opts.timeoutSeconds,
    onOutput: opts.onLine
      ? ({ stream, data }) => {
          if (stream !== "stdout") return;
          buf += dec.decode(data, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n")) >= 0) {
            opts.onLine!(buf.slice(0, i));
            buf = buf.slice(i + 1);
          }
        }
      : undefined,
  });
  if (opts.onLine && buf) opts.onLine(buf);
  return { exitCode: r.exitCode ?? -1, stdout: r.stdout, stderr: r.stderr };
}

export async function ms<T>(fn: () => Promise<T>): Promise<[T, number]> {
  const t0 = performance.now();
  const r = await fn();
  return [r, Math.round(performance.now() - t0)];
}

// ---- Disk object helpers (S3 API through the SDK; no mount needed) ----

export async function putJson(disk: Disk, key: string, value: unknown) {
  await disk.putObject(key, JSON.stringify(value, null, 2) + "\n", "application/json");
}

export async function getText(disk: Disk, key: string): Promise<string | null> {
  if (!(await disk.headObject(key))) return null;
  return new TextDecoder().decode(await disk.getObject(key));
}

export async function getJson<T>(disk: Disk, key: string): Promise<T | null> {
  const t = await getText(disk, key);
  return t === null ? null : (JSON.parse(t) as T);
}
