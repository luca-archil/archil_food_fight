/** Local-only sign-in for testing (NODE_ENV !== production and SFF_DEV_LOGIN=1). */
import { NextResponse } from "next/server";
import { devLoginAllowed, makeSession, safeNext, sessionCookie } from "@/server/auth";

export async function GET(req: Request) {
  if (!devLoginAllowed()) return NextResponse.json({ error: "dev sign-in is disabled" }, { status: 404 });
  const url = new URL(req.url);
  const login = (url.searchParams.get("as") ?? "dev").replace(/[^A-Za-z0-9-]/g, "").slice(0, 39) || "dev";
  const res = NextResponse.redirect(new URL(safeNext(url.searchParams.get("next")), url.origin));
  res.cookies.set(sessionCookie(await makeSession({ login: `dev-${login}`, name: `Dev ${login}`, provider: "dev" })));
  return res;
}
