import { NextResponse } from "next/server";
import { listMatchups } from "@/server/matchups";
import { startMatchup } from "@/server/runs";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ matchups: await listMatchups() });
}

export async function POST(req: Request) {
  const body = (await req.json().catch(() => ({}))) as { a?: string; b?: string; category?: string };
  const r = await startMatchup({ a: body.a ?? "", b: body.b ?? "", category: body.category ?? "" });
  return r.ok ? NextResponse.json(r) : NextResponse.json({ error: r.error }, { status: r.status });
}
