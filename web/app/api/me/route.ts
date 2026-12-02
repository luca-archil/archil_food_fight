import { NextResponse } from "next/server";
import { currentUser, devLoginAllowed, githubConfigured, isAdmin } from "@/server/auth";
import { runsEnabled } from "@/server/runs";
import { usageToday } from "@/server/limits";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await currentUser();
  const usage = user ? await usageToday(user.login) : null;
  return NextResponse.json(
    { user, admin: isAdmin(user), providers: { github: githubConfigured(), dev: devLoginAllowed() }, runs_enabled: runsEnabled(), usage },
    { headers: { "cache-control": "no-store" } },
  );
}
