/** Status of a delivery — only for the person who started it. */
import { NextResponse } from "next/server";
import { currentUser } from "@/server/auth";
import { getJson } from "../../../../../src/lib/archil.js";
import { registryDisk } from "../../../../../src/registry/registry.js";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await currentUser();
  if (!user || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) return NextResponse.json({ error: "not found" }, { status: 404 });
  const rec = await getJson<{ by: string }>(await registryDisk(), `deliveries/${id}.json`);
  if (!rec) return NextResponse.json({ status: "starting" }, { headers: { "cache-control": "no-store" } });
  if (rec.by !== user.login) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json(rec, { headers: { "cache-control": "no-store" } });
}
