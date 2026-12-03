import { NextResponse } from "next/server";
import { listMatchups } from "@/server/matchups";
import { startMatchup } from "@/server/runs";
import { currentUser } from "@/server/auth";
import { clientIp, rateLimit } from "@/server/limits";

export const dynamic = "force-dynamic";
/** The fight runs inside this request (after the response): Vercel Pro allows up to 800 s. */
export const maxDuration = 800;

export async function GET() {
  return NextResponse.json({ matchups: await listMatchups() });
}

export async function POST(req: Request) {
  if (!rateLimit(`start:${clientIp(req)}`, 4)) return NextResponse.json({ error: "Slow down a little." }, { status: 429 });
  const body = (await req.json().catch(() => ({}))) as { a?: string; b?: string; category?: string };
  const r = await startMatchup(await currentUser(), { a: body.a ?? "", b: body.b ?? "", category: body.category ?? "" });
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status });
}
