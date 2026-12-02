import { NextResponse } from "next/server";
import { runsEnabled } from "@/server/runs";

export const dynamic = "force-dynamic";
export async function GET() {
  return NextResponse.json({ runs_enabled: runsEnabled() });
}
