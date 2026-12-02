import { NextResponse } from "next/server";
import { startFork } from "@/server/runs";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ disk: string }> }) {
  const { disk } = await ctx.params;
  const body = (await req.json().catch(() => ({}))) as { from?: string; instruction?: string };
  const r = await startFork(disk, body);
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status });
}
