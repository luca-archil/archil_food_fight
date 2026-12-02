import { NextResponse } from "next/server";
import { SESSION_COOKIE, safeNext } from "@/server/auth";

export async function POST(req: Request) {
  const url = new URL(req.url);
  const res = NextResponse.redirect(new URL(safeNext(url.searchParams.get("next")), url.origin), 303);
  res.cookies.delete(SESSION_COOKIE);
  return res;
}
