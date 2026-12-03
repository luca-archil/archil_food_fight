/** Start GitHub sign-in: random `state` in a short-lived cookie (CSRF), then GitHub's authorize page. */
import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { githubConfigured, safeNext, siteOrigin } from "@/server/auth";

export async function GET(req: Request) {
  if (!githubConfigured()) return NextResponse.json({ error: "GitHub sign-in isn't configured on this server" }, { status: 503 });
  const url = new URL(req.url);
  const state = randomBytes(16).toString("hex");
  const auth = new URL("https://github.com/login/oauth/authorize");
  auth.searchParams.set("client_id", process.env.SFF_GITHUB_CLIENT_ID!);
  auth.searchParams.set("redirect_uri", `${siteOrigin(req)}/api/auth/callback/github`);
  auth.searchParams.set("scope", "read:user"); // identity only
  auth.searchParams.set("state", state);
  const res = NextResponse.redirect(auth);
  const opts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: 600 };
  res.cookies.set("sff_oauth_state", state, opts);
  res.cookies.set("sff_oauth_next", safeNext(url.searchParams.get("next")), opts);
  return res;
}
