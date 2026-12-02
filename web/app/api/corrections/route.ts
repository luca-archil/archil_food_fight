/** "Owner? Request a correction" (spec §13). Stored locally for review; no email is sent. */
import { NextResponse } from "next/server";
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { clientIp, rateLimit } from "@/server/limits";

export async function POST(req: Request) {
  if (!rateLimit(`corr:${clientIp(req)}`, 3)) return NextResponse.json({ error: "Too many requests — try again in a minute." }, { status: 429 });
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof b.website === "string" && b.website) return NextResponse.json({ ok: true }); // honeypot: bots fill every field
  const str = (x: unknown, n: number) => (typeof x === "string" ? x.trim().slice(0, n) : "");
  const entry = { at: new Date().toISOString(), disk: str(b.disk, 40), name: str(b.name, 120), contact: str(b.contact, 200), message: str(b.message, 4000) };
  if (!entry.message || !entry.contact) return NextResponse.json({ error: "Add a way to reach you and what needs fixing." }, { status: 400 });
  const dir = path.join(process.cwd(), ".data");
  await mkdir(dir, { recursive: true });
  await appendFile(path.join(dir, "corrections.jsonl"), JSON.stringify(entry) + "\n");
  return NextResponse.json({ ok: true });
}
