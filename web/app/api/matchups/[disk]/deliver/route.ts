/**
 * Send this fight to the caller's own Archil disk (scripts/deliver.ts). Needs sign-in; the disk token travels only in
 * the job's environment — never on a command line, in a log, or in storage.
 */
import { spawn } from "node:child_process";
import { mkdir, open } from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { currentUser } from "@/server/auth";
import { clientIp, rateLimit } from "@/server/limits";
import { getMatchup } from "@/server/matchups";
import { registryDisk } from "../../../../../../src/registry/registry.js";

export const dynamic = "force-dynamic";
const PER_USER_DAILY = Number(process.env.SFF_USER_DAILY_DELIVERIES ?? "10");

export async function POST(req: Request, ctx: { params: Promise<{ disk: string }> }) {
  const { disk } = await ctx.params;
  if (!rateLimit(`deliver:${clientIp(req)}`, 4)) return NextResponse.json({ error: "Slow down a little." }, { status: 429 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in to send a fight to your Archil disk." }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { to?: string; token?: string };
  const to = (b.to ?? "").trim();
  const token = (b.token ?? "").trim();
  if (!/^dsk-[0-9a-f]{8,}$/.test(to)) return NextResponse.json({ error: "That doesn't look like a disk ID (dsk-…)." }, { status: 400 });
  if (token.length < 16 || /\s/.test(token)) return NextResponse.json({ error: "Paste the disk token exactly as Archil showed it." }, { status: 400 });
  const view = await getMatchup(disk).catch(() => null);
  if (!view || view.status !== "judged") return NextResponse.json({ error: "Only finished fights can be sent." }, { status: 409 });

  const day = new Date().toISOString().slice(0, 10);
  const login = user.login.replace(/[^A-Za-z0-9_-]/g, "_");
  const reg = await registryDisk();
  const mine = (await reg.listObjects(`deliveries/${day}-${login}-`)).objects.length;
  if (mine >= PER_USER_DAILY) return NextResponse.json({ error: `That's ${PER_USER_DAILY} deliveries today — try again tomorrow.` }, { status: 429 });

  const id = `${day}-${login}-${Date.now().toString(36)}`;
  const root = path.resolve(process.cwd(), "..");
  await mkdir(path.join(root, "results"), { recursive: true });
  const log = await open(path.join(root, `results/web-deliver-${id}.log`), "w");
  const child = spawn("npx", ["tsx", "--env-file-if-exists=.env", "scripts/deliver.ts", "--disk", disk, "--to", to, "--id", id, "--by", user.login], {
    cwd: root,
    detached: true,
    stdio: ["ignore", log.fd, log.fd],
    env: { ...process.env, SFF_DELIVER_TOKEN: token },
  });
  child.unref();
  await log.close();
  return NextResponse.json({ ok: true, id });
}
