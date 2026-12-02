import { NextResponse } from "next/server";
import { getMatchup } from "@/server/matchups";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ disk: string }> }) {
  const { disk } = await ctx.params;
  try {
    return NextResponse.json(await getMatchup(disk), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "not found" }, { status: 404 });
  }
}
