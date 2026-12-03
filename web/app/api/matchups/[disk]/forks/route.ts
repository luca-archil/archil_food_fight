import { NextResponse } from "next/server";
import { startFork } from "@/server/runs";
import { currentUser } from "@/server/auth";
import { clientIp, rateLimit } from "@/server/limits";

export const dynamic = "force-dynamic";
/** The what-if runs inside this request (after the response): Vercel Pro allows up to 800 s. */
export const maxDuration = 800;

export async function POST(req: Request, ctx: { params: Promise<{ disk: string }> }) {
  const { disk } = await ctx.params;
  if (!rateLimit(`fork:${clientIp(req)}`, 4)) return NextResponse.json({ error: "Slow down a little." }, { status: 429 });
  const body = (await req.json().catch(() => ({}))) as { from?: string; instruction?: string };
  const r = await startFork(await currentUser(), disk, body);
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status });
}
