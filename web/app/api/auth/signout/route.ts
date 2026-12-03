import { NextResponse } from "next/server";
import { SESSION_COOKIE, safeNext, siteOrigin } from "@/server/auth";

export async function POST(req: Request) {
  const url = new URL(req.url);
  const res = NextResponse.redirect(new URL(safeNext(url.searchParams.get("next")), siteOrigin(req)), 303);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
