/**
 * The signed-in person's two opt-ins: "I have an Archil account" (honor system → bonus runs) and "Show my GitHub name
 * on fights I run". Body: { archil?: boolean, show_name?: boolean }. Returns the updated usage for the runs counter.
 */
import { NextResponse } from "next/server";
import { currentUser } from "@/server/auth";
import { clientIp, rateLimit, usageToday } from "@/server/limits";
import { setPerks } from "../../../../../src/registry/registry.js";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!rateLimit(`perks:${clientIp(req)}`, 20)) return NextResponse.json({ error: "Slow down a little." }, { status: 429 });
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { archil?: unknown; show_name?: unknown };
  const perks = {
    archil: typeof b.archil === "boolean" ? b.archil : undefined,
    show_name: typeof b.show_name === "boolean" ? b.show_name : undefined,
  };
  if (perks.archil === undefined && perks.show_name === undefined) return NextResponse.json({ error: "Nothing to change." }, { status: 400 });
  await setPerks(user.login, perks);
  return NextResponse.json({ usage: await usageToday(user.login) }, { headers: { "cache-control": "no-store" } });
}
