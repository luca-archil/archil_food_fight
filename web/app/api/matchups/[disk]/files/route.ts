import { NextResponse } from "next/server";
import { FileNotShown, listFightFiles, readFightFile } from "@/server/files";
import { clientIp, rateLimit } from "@/server/limits";

export const dynamic = "force-dynamic";

/** GET …/files → the disk's file list; GET …/files?key=path → one file's contents (if it may be shown). */
export async function GET(req: Request, ctx: { params: Promise<{ disk: string }> }) {
  const { disk } = await ctx.params;
  const key = new URL(req.url).searchParams.get("key");
  if (!rateLimit(`files:${clientIp(req)}`, 60)) return NextResponse.json({ error: "Slow down a little." }, { status: 429 });
  try {
    if (key == null) return NextResponse.json({ files: await listFightFiles(disk) }, { headers: { "cache-control": "no-store" } });
    return NextResponse.json(await readFightFile(disk, key), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof FileNotShown) return NextResponse.json({ error: e.message }, { status: e.status });
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
}
